const test = require("node:test");
const assert = require("node:assert/strict");
const db = require("../models");
const chatController = require("../controllers/chatController");
const { buildReceiptSummary, resolveAttachmentMeta } = require("../lib/chatHelpers");
const { shouldSendPushForNotification } = require("../lib/pushNotifications");

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    sent: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(key, value) {
      this.headers[key] = value;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.sent = payload;
      return this;
    },
  };
}

test("listMessages returns latest messages in ascending chronological order (newest last)", async () => {
  const originalFindAll = db.ChatMessage.findAll;
  const originalUserCount = db.User.count;
  let capturedOptions = null;

  db.User.count = async () => 3;
  db.ChatMessage.findAll = async (options) => {
    capturedOptions = options;
    return [
      { id: 12, userId: 1, message: "latest", createdAt: "2026-11-27T10:02:00Z" },
      { id: 11, userId: 1, message: "middle", createdAt: "2026-11-27T10:01:00Z" },
      { id: 10, userId: 1, message: "oldest", createdAt: "2026-11-27T10:00:00Z" },
    ];
  };

  try {
    const res = createMockRes();
    await chatController.listMessages({ query: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(capturedOptions.order, [["id", "DESC"]]);
    assert.deepEqual(
      res.body.data.messages.map((m) => m.id),
      [10, 11, 12]
    );
  } finally {
    db.ChatMessage.findAll = originalFindAll;
    db.User.count = originalUserCount;
  }
});

test("listMessages supports ?after= cursor in ascending order for incremental realtime sync", async () => {
  const originalFindAll = db.ChatMessage.findAll;
  const originalUserCount = db.User.count;
  let capturedOptions = null;

  db.User.count = async () => 3;
  db.ChatMessage.findAll = async (options) => {
    capturedOptions = options;
    return [
      { id: 13, userId: 2, message: "new 1", createdAt: "2026-11-27T10:03:00Z" },
      { id: 14, userId: 2, message: "new 2", createdAt: "2026-11-27T10:04:00Z" },
    ];
  };

  try {
    const res = createMockRes();
    await chatController.listMessages({ query: { after: "12" } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(capturedOptions.order, [["id", "ASC"]]);
    assert.deepEqual(
      res.body.data.messages.map((m) => m.id),
      [13, 14]
    );
  } finally {
    db.ChatMessage.findAll = originalFindAll;
    db.User.count = originalUserCount;
  }
});

test("browser push notifications are enabled for team_chat and chat_mention alongside task_assigned", () => {
  assert.equal(shouldSendPushForNotification("task_assigned"), true);
  assert.equal(shouldSendPushForNotification("team_chat"), true);
  assert.equal(shouldSendPushForNotification("chat_mention"), true);
  assert.equal(shouldSendPushForNotification("unknown_type"), false);
});

test("createMessage creates chat notifications for other active users with /dashboard/chat link", async () => {
  const originalUserFindAll = db.User.findAll;
  const originalChatCreate = db.ChatMessage.create;
  const originalChatFindByPk = db.ChatMessage.findByPk;
  const originalNotificationBulkCreate = db.Notification.bulkCreate;
  const originalTransaction = db.sequelize.transaction;
  let capturedNotifications = [];

  db.sequelize.transaction = async (cb) => cb({ fake: true });
  db.User.findAll = async () => [
    { id: 1, name: "Ramesh" },
    { id: 2, name: "Amit" },
    { id: 3, name: "Priya" },
  ];
  db.ChatMessage.create = async () => ({ id: 55 });
  db.ChatMessage.findByPk = async () => ({
    id: 55,
    userId: 1,
    message: "Hello @Priya check this",
    mentions: [3],
    createdAt: "2026-11-27T10:05:00Z",
    author: { id: 1, name: "Ramesh" },
    attachments: [],
    receipts: [],
  });
  db.Notification.bulkCreate = async (rows) => {
    capturedNotifications = rows;
    return rows;
  };

  try {
    const res = createMockRes();
    await chatController.createMessage(
      { user: { id: 1, name: "Ramesh" }, body: { message: "Hello @Priya check this" } },
      res
    );
    assert.equal(res.statusCode, 201);
    assert.equal(capturedNotifications.length, 2);
    assert.deepEqual(capturedNotifications, [
      {
        userId: 2,
        type: "team_chat",
        title: "New message from Ramesh",
        message: "Hello @Priya check this",
        link: "/dashboard/chat",
        dedupeKey: "chat:55:2",
      },
      {
        userId: 3,
        type: "chat_mention",
        title: "Ramesh mentioned you in team chat",
        message: "Hello @Priya check this",
        link: "/dashboard/chat",
        dedupeKey: "chat:55:3",
      },
    ]);
  } finally {
    db.User.findAll = originalUserFindAll;
    db.ChatMessage.create = originalChatCreate;
    db.ChatMessage.findByPk = originalChatFindByPk;
    db.Notification.bulkCreate = originalNotificationBulkCreate;
    db.sequelize.transaction = originalTransaction;
  }
});

test("createMessage supports replyToId and voice/media attachments without text", async () => {
  const originalUserFindAll = db.User.findAll;
  const originalChatCreate = db.ChatMessage.create;
  const originalChatFindByPk = db.ChatMessage.findByPk;
  const originalAttachmentCreate = db.ChatAttachment.create;
  const originalNotificationBulkCreate = db.Notification.bulkCreate;
  const originalTransaction = db.sequelize.transaction;

  let createdMsgPayload = null;
  const createdAttachments = [];
  db.sequelize.transaction = async (cb) => cb({ fake: true });
  db.User.findAll = async () => [
    { id: 1, name: "Ramesh" },
    { id: 2, name: "Nisha" },
  ];
  db.ChatMessage.create = async (payload) => {
    createdMsgPayload = payload;
    return { id: 99 };
  };
  db.ChatAttachment.create = async (row) => {
    const created = { id: createdAttachments.length + 1, ...row };
    createdAttachments.push(created);
    return created;
  };
  db.ChatMessage.findByPk = async (id) => {
    if (id === 40) return { id: 40 };
    return {
      id: 99,
      userId: 1,
      replyToId: 40,
      messageType: "audio",
      message: "",
      mentions: [],
      createdAt: "2026-11-27T10:10:00Z",
      author: { id: 1, name: "Ramesh" },
      replyTo: { id: 40, userId: 2, message: "Please send voice update", author: { id: 2, name: "Nisha" }, attachments: [] },
      attachments: [{ id: 7, messageId: 99, category: "audio", fileName: "voice.webm", mimeType: "audio/webm", fileSize: 1200, durationSeconds: 8 }],
      receipts: [],
    };
  };
  db.Notification.bulkCreate = async () => [];

  try {
    const res = createMockRes();
    await chatController.createMessage(
      {
        user: { id: 1, name: "Ramesh" },
        body: { message: "", replyToId: "40", durations: "[8]" },
        files: [
          {
            originalname: "voice.webm",
            mimetype: "audio/webm;codecs=opus",
            size: 1200,
            buffer: Buffer.from("webm-audio"),
          },
        ],
      },
      res
    );
    assert.equal(res.statusCode, 201);
    assert.equal(createdMsgPayload.replyToId, 40);
    assert.equal(createdMsgPayload.messageType, "audio");
    assert.equal(createdAttachments.length, 1);
    assert.equal(createdAttachments[0].mimeType, "audio/webm");
    assert.equal(createdAttachments[0].durationSeconds, 8);
    assert.equal(res.body.data.message.replyTo.id, 40);
    assert.equal(res.body.data.message.receiptSummary.tickState, "sent");
  } finally {
    db.User.findAll = originalUserFindAll;
    db.ChatMessage.create = originalChatCreate;
    db.ChatMessage.findByPk = originalChatFindByPk;
    db.ChatAttachment.create = originalAttachmentCreate;
    db.Notification.bulkCreate = originalNotificationBulkCreate;
    db.sequelize.transaction = originalTransaction;
  }
});

test("createMessage chunks attachments larger than 3 MB and getAttachment reassembles them", async () => {
  const originalUserFindAll = db.User.findAll;
  const originalChatCreate = db.ChatMessage.create;
  const originalChatFindByPk = db.ChatMessage.findByPk;
  const originalAttachmentCreate = db.ChatAttachment.create;
  const originalAttachmentFindByPk = db.ChatAttachment.findByPk;
  const originalChunkCreate = db.ChatAttachmentChunk.create;
  const originalChunkFindAll = db.ChatAttachmentChunk.findAll;
  const originalNotificationBulkCreate = db.Notification.bulkCreate;
  const originalTransaction = db.sequelize.transaction;

  const bigBuffer = Buffer.alloc(3.5 * 1024 * 1024, 0x42);
  let storedAttachment = null;
  const storedChunks = [];

  db.sequelize.transaction = async (cb) => cb({ fake: true });
  db.User.findAll = async () => [{ id: 1, name: "Ramesh" }];
  db.ChatMessage.create = async () => ({ id: 201 });
  db.ChatAttachment.create = async (row) => {
    storedAttachment = { id: 501, ...row };
    return storedAttachment;
  };
  db.ChatAttachmentChunk.create = async (row) => {
    storedChunks.push(row);
    return row;
  };
  db.ChatMessage.findByPk = async () => ({
    id: 201,
    userId: 1,
    messageType: "image",
    message: "",
    mentions: [],
    createdAt: "2026-11-27T11:00:00Z",
    author: { id: 1, name: "Ramesh" },
    attachments: [{ id: 501, messageId: 201, category: "image", fileName: "large.png", mimeType: "image/png", fileSize: bigBuffer.length }],
    receipts: [],
  });
  db.Notification.bulkCreate = async () => [];
  db.ChatAttachment.findByPk = async () => storedAttachment;
  db.ChatAttachmentChunk.findAll = async () => storedChunks.map((c) => ({ chunkData: c.chunkData }));

  try {
    const createRes = createMockRes();
    await chatController.createMessage(
      {
        user: { id: 1, name: "Ramesh" },
        body: { message: "" },
        files: [{ originalname: "large.png", mimetype: "image/png", size: bigBuffer.length, buffer: bigBuffer }],
      },
      createRes
    );
    assert.equal(createRes.statusCode, 201);
    assert.equal(storedAttachment.isChunked, true);
    assert.equal(storedAttachment.fileData, null);
    assert.equal(storedChunks.length, 2);

    const downloadRes = createMockRes();
    await chatController.getAttachment({ params: { attachmentId: "501" }, query: { download: "1" } }, downloadRes);
    assert.equal(downloadRes.statusCode, 200);
    assert.equal(downloadRes.sent.length, bigBuffer.length);
  } finally {
    db.User.findAll = originalUserFindAll;
    db.ChatMessage.create = originalChatCreate;
    db.ChatMessage.findByPk = originalChatFindByPk;
    db.ChatAttachment.create = originalAttachmentCreate;
    db.ChatAttachment.findByPk = originalAttachmentFindByPk;
    db.ChatAttachmentChunk.create = originalChunkCreate;
    db.ChatAttachmentChunk.findAll = originalChunkFindAll;
    db.Notification.bulkCreate = originalNotificationBulkCreate;
    db.sequelize.transaction = originalTransaction;
  }
});

test("buildReceiptSummary distinguishes sent, delivered, and seen ticks accurately", () => {
  assert.equal(buildReceiptSummary(1, [], 4).tickState, "sent");
  assert.equal(
    buildReceiptSummary(1, [{ userId: 2, deliveredAt: "2026-11-27T10:00:00Z", seenAt: null }], 4).tickState,
    "delivered"
  );
  assert.equal(
    buildReceiptSummary(
      1,
      [
        { userId: 2, deliveredAt: "2026-11-27T10:00:00Z", seenAt: "2026-11-27T10:01:00Z" },
        { userId: 3, deliveredAt: "2026-11-27T10:00:00Z", seenAt: null },
      ],
      4
    ).tickState,
    "delivered"
  );
  assert.equal(
    buildReceiptSummary(
      1,
      [{ userId: 2, deliveredAt: "2026-11-27T10:00:00Z", seenAt: "2026-11-27T10:01:00Z" }],
      4
    ).tickState,
    "seen"
  );
});

test("getMessageInfo lists seenBy, deliveredTo, and notDeliveredTo recipients cleanly", async () => {
  const originalChatFindByPk = db.ChatMessage.findByPk;
  const originalUserFindAll = db.User.findAll;
  const originalReceiptFindAll = db.ChatMessageReceipt.findAll;

  db.ChatMessage.findByPk = async () => ({
    get: () => ({
      id: 77,
      userId: 1,
      message: "Deploy check",
      messageType: "text",
      createdAt: "2026-11-27T10:00:00Z",
      author: { id: 1, name: "Ramesh" },
      attachments: [],
    }),
  });
  db.User.findAll = async () => [
    { id: 1, name: "Ramesh", role: "manager" },
    { id: 2, name: "Nisha", role: "employee" },
    { id: 3, name: "Amit", role: "employee" },
    { id: 4, name: "Kanika", role: "team_lead" },
  ];
  db.ChatMessageReceipt.findAll = async () => [
    { userId: 2, deliveredAt: "2026-11-27T10:01:00Z", seenAt: "2026-11-27T10:02:00Z" },
    { userId: 3, deliveredAt: "2026-11-27T10:01:30Z", seenAt: null },
  ];

  try {
    const res = createMockRes();
    await chatController.getMessageInfo({ params: { id: "77" }, user: { id: 1 } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.data.seenBy.map((u) => u.name), ["Nisha"]);
    assert.deepEqual(res.body.data.deliveredTo.map((u) => u.name), ["Amit"]);
    assert.deepEqual(res.body.data.notDeliveredTo.map((u) => u.name), ["Kanika"]);
    assert.equal(res.body.data.notSeenCount, 2);
  } finally {
    db.ChatMessage.findByPk = originalChatFindByPk;
    db.User.findAll = originalUserFindAll;
    db.ChatMessageReceipt.findAll = originalReceiptFindAll;
  }
});

test("getAttachment sends attachment download headers when download=1", async () => {
  const originalFindByPk = db.ChatAttachment.findByPk;
  db.ChatAttachment.findByPk = async () => ({
    id: 15,
    category: "document",
    fileName: "report.pdf",
    mimeType: "application/pdf",
    fileData: Buffer.from("%PDF-1.4 sample"),
  });

  try {
    const res = createMockRes();
    await chatController.getAttachment({ params: { attachmentId: "15" }, query: { download: "1" } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["Content-Type"], "application/pdf");
    assert.match(res.headers["Content-Disposition"], /^attachment; filename="report\.pdf"/);
    assert.equal(Buffer.isBuffer(res.sent), true);
  } finally {
    db.ChatAttachment.findByPk = originalFindByPk;
  }
});

test("resolveAttachmentMeta supports image, video, audio, and document formats", () => {
  assert.deepEqual(
    resolveAttachmentMeta({ originalname: "photo.png", mimetype: "image/png" }),
    { category: "image", mimeType: "image/png" }
  );
  assert.deepEqual(
    resolveAttachmentMeta({ originalname: "clip.mp4", mimetype: "video/mp4" }),
    { category: "video", mimeType: "video/mp4" }
  );
  assert.deepEqual(
    resolveAttachmentMeta({ originalname: "voice.webm", mimetype: "audio/webm;codecs=opus" }),
    { category: "audio", mimeType: "audio/webm" }
  );
  assert.deepEqual(
    resolveAttachmentMeta({ originalname: "sheet.xlsx", mimetype: "application/octet-stream" }),
    {
      category: "document",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }
  );
});

test("deleteMessage hides message only for caller when scope is 'me'", async () => {
  const originalChatFindByPk = db.ChatMessage.findByPk;
  const originalHiddenBulkCreate = db.ChatMessageHidden.bulkCreate;
  const originalHiddenFindAll = db.ChatMessageHidden.findAll;
  const originalChatFindAll = db.ChatMessage.findAll;
  const originalUserCount = db.User.count;

  const hiddenRows = [];
  let capturedListWhere = null;

  db.ChatMessage.findByPk = async () => ({ id: 88, userId: 2 });
  db.ChatMessageHidden.bulkCreate = async (rows) => {
    hiddenRows.push(...rows);
    return rows;
  };
  db.ChatMessageHidden.findAll = async () => hiddenRows;
  db.User.count = async () => 2;
  db.ChatMessage.findAll = async (options) => {
    capturedListWhere = options.where;
    return [];
  };

  try {
    const res = createMockRes();
    await chatController.deleteMessage(
      { params: { id: "88" }, query: { scope: "me" }, user: { id: 1 } },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.scope, "me");
    assert.deepEqual(hiddenRows, [{ messageId: 88, userId: 1 }]);

    const listRes = createMockRes();
    await chatController.listMessages({ query: {}, user: { id: 1 } }, listRes);
    assert.equal(listRes.statusCode, 200);
    assert.ok(capturedListWhere);
  } finally {
    db.ChatMessage.findByPk = originalChatFindByPk;
    db.ChatMessageHidden.bulkCreate = originalHiddenBulkCreate;
    db.ChatMessageHidden.findAll = originalHiddenFindAll;
    db.ChatMessage.findAll = originalChatFindAll;
    db.User.count = originalUserCount;
  }
});

test("deleteMessage scope 'everyone' requires sender and deletes attachments + message text", async () => {
  const originalChatFindByPk = db.ChatMessage.findByPk;
  const originalChatUpdate = db.ChatMessage.update;
  const originalAttachmentDestroy = db.ChatAttachment.destroy;
  const originalUserCount = db.User.count;
  const originalTransaction = db.sequelize.transaction;

  let destroyedMsgId = null;
  let updatedFields = null;

  db.sequelize.transaction = async (cb) => cb({ fake: true });
  db.User.count = async () => 3;
  db.ChatAttachment.destroy = async ({ where }) => {
    destroyedMsgId = where.messageId;
  };
  db.ChatMessage.update = async (fields) => {
    updatedFields = fields;
    return [1];
  };
  db.ChatMessage.findByPk = async (id, opts) => {
    if (!opts) return { id, userId: 1, message: "secret" };
    return {
      id,
      userId: 1,
      message: "",
      messageType: "deleted",
      deletedForEveryoneAt: updatedFields?.deletedForEveryoneAt || new Date(),
      author: { id: 1, name: "Ramesh" },
      attachments: [],
      receipts: [],
    };
  };

  try {
    const forbiddenRes = createMockRes();
    await chatController.deleteMessage(
      { params: { id: "50" }, query: { scope: "everyone" }, user: { id: 2 } },
      forbiddenRes
    );
    assert.equal(forbiddenRes.statusCode, 403);

    const okRes = createMockRes();
    await chatController.deleteMessage(
      { params: { id: "50" }, query: { scope: "everyone" }, user: { id: 1 } },
      okRes
    );
    assert.equal(okRes.statusCode, 200);
    assert.equal(destroyedMsgId, 50);
    assert.equal(updatedFields.messageType, "deleted");
    assert.equal(updatedFields.message, "");
    assert.equal(okRes.body.data.message.messageType, "deleted");
    assert.ok(okRes.body.data.message.deletedForEveryoneAt);
  } finally {
    db.ChatMessage.findByPk = originalChatFindByPk;
    db.ChatMessage.update = originalChatUpdate;
    db.ChatAttachment.destroy = originalAttachmentDestroy;
    db.User.count = originalUserCount;
    db.sequelize.transaction = originalTransaction;
  }
});

test("deleteMessage blocks scope 'everyone' after 6 hours", async () => {
  const originalChatFindByPk = db.ChatMessage.findByPk;
  const sevenHoursAgo = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString();
  db.ChatMessage.findByPk = async () => ({ id: 61, userId: 1, createdAt: sevenHoursAgo });

  try {
    const res = createMockRes();
    await chatController.deleteMessage(
      { params: { id: "61" }, query: { scope: "everyone" }, user: { id: 1 } },
      res
    );
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /6 hours/i);
  } finally {
    db.ChatMessage.findByPk = originalChatFindByPk;
  }
});

test("editMessage allows sender within 3 hours, sets editedAt, and blocks after 3 hours or non-sender", async () => {
  const originalChatFindByPk = db.ChatMessage.findByPk;
  const originalChatUpdate = db.ChatMessage.update;
  const originalUserFindAll = db.User.findAll;

  let currentRecord = {
    id: 71,
    userId: 1,
    message: "Original text",
    messageType: "text",
    deletedForEveryoneAt: null,
    createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    attachments: [],
    receipts: [],
    author: { id: 1, name: "Ramesh" },
  };
  let updatedFields = null;

  db.User.findAll = async () => [
    { id: 1, name: "Ramesh" },
    { id: 2, name: "Nisha" },
  ];
  db.ChatMessage.findByPk = async () => currentRecord;
  db.ChatMessage.update = async (fields) => {
    updatedFields = fields;
    currentRecord = { ...currentRecord, ...fields };
    return [1];
  };

  try {
    const forbiddenRes = createMockRes();
    await chatController.editMessage(
      { params: { id: "71" }, body: { message: "Hijack" }, user: { id: 2 } },
      forbiddenRes
    );
    assert.equal(forbiddenRes.statusCode, 403);

    const okRes = createMockRes();
    await chatController.editMessage(
      { params: { id: "71" }, body: { message: "Updated @Nisha please check" }, user: { id: 1 } },
      okRes
    );
    assert.equal(okRes.statusCode, 200);
    assert.equal(updatedFields.message, "Updated @Nisha please check");
    assert.deepEqual(updatedFields.mentions, [2]);
    assert.ok(updatedFields.editedAt instanceof Date);
    assert.ok(okRes.body.data.message.editedAt);

    currentRecord = {
      ...currentRecord,
      createdAt: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(),
    };
    const expiredRes = createMockRes();
    await chatController.editMessage(
      { params: { id: "71" }, body: { message: "Too late" }, user: { id: 1 } },
      expiredRes
    );
    assert.equal(expiredRes.statusCode, 400);
    assert.match(expiredRes.body.message, /3 hours/i);
  } finally {
    db.ChatMessage.findByPk = originalChatFindByPk;
    db.ChatMessage.update = originalChatUpdate;
    db.User.findAll = originalUserFindAll;
  }
});

const notificationController = require("../controllers/notificationController");

test("listMessages automatically marks unread chat notifications as read when opening chat", async () => {
  const originalFindAll = db.ChatMessage.findAll;
  const originalUserCount = db.User.count;
  const originalNotifUpdate = db.Notification.update;
  const originalHiddenFindAll = db.ChatMessageHidden.findAll;
  let capturedWhere = null;

  db.User.count = async () => 3;
  db.ChatMessageHidden.findAll = async () => [];
  db.ChatMessage.findAll = async () => [
    { id: 10, userId: 2, message: "hello", createdAt: "2026-12-05T10:00:00Z" },
  ];
  db.Notification.update = async (values, options) => {
    assert.ok(values.readAt instanceof Date);
    capturedWhere = options.where;
    return [4];
  };

  try {
    const res = createMockRes();
    await chatController.listMessages({ query: {}, user: { id: 7 } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.markedChatNotificationsCount, 4);
    assert.equal(capturedWhere.userId, 7);
    assert.equal(capturedWhere.readAt, null);

    const directRes = createMockRes();
    await notificationController.markChatNotificationsRead({ user: { id: 7 } }, directRes);
    assert.equal(directRes.statusCode, 200);
    assert.equal(directRes.body.data.updatedCount, 4);
  } finally {
    db.ChatMessage.findAll = originalFindAll;
    db.User.count = originalUserCount;
    db.Notification.update = originalNotifUpdate;
    db.ChatMessageHidden.findAll = originalHiddenFindAll;
  }
});
