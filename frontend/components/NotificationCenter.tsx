"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import API from "@/lib/axios";
import { useAuth } from "@/context/AuthContext";
import {
  disableMeetingNotificationSound,
  enableMeetingNotificationSound,
  isMeetingNotificationSoundEnabled,
  unlockMeetingNotificationSound,
} from "@/lib/meetingNotificationSound";

interface NotificationItem {
  id: number;
  type: string;
  title: string;
  message: string;
  link: string;
  readAt: string | null;
  createdAt: string;
}

interface NotificationResponse {
  success: boolean;
  data: { notifications: NotificationItem[]; unreadCount: number };
}

function toApplicationServerKey(value: string): ArrayBuffer {
  const padded = `${value}${"=".repeat((4 - (value.length % 4)) % 4)}`;
  const decoded = window.atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function dateLabel(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function isChatNotification(notification: NotificationItem) {
  return (
    notification.type === "team_chat" ||
    notification.type === "chat_mention" ||
    Boolean(notification.link?.startsWith("/dashboard/chat"))
  );
}

export default function NotificationCenter() {
  const { user } = useAuth();
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const notificationsRef = useRef<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [pushSupported, setPushSupported] = useState(false);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState("");
  const [meetingSoundEnabled, setMeetingSoundEnabled] = useState(false);

  const loadNotifications = useCallback(async () => {
    try {
      const response = await API.get<NotificationResponse>("/users/notifications");
      setNotifications(response.data.data.notifications || []);
      setUnreadCount(response.data.data.unreadCount || 0);
    } catch {
      // Keep the notification menu usable even if a refresh briefly fails.
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    const initTimer = window.setTimeout(() => {
      void loadNotifications();
    }, 0);
    const timer = window.setInterval(() => void loadNotifications(), 30000);
    const onNewNotification = (event: Event) => {
      const notification = (event as CustomEvent<NotificationItem>).detail;
      if (!notification) return;
      const viewingChat =
        typeof window !== "undefined" &&
        window.location.pathname.startsWith("/dashboard/chat") &&
        document.visibilityState === "visible" &&
        isChatNotification(notification);
      const effectiveNotification = viewingChat
        ? { ...notification, readAt: notification.readAt || new Date().toISOString() }
        : notification;
      if (viewingChat && !notification.readAt) {
        void API.patch(`/users/notifications/${notification.id}/read`).catch(() => {});
      }
      setNotifications((current) => [effectiveNotification, ...current.filter((item) => item.id !== effectiveNotification.id)].slice(0, 50));
      if (!effectiveNotification.readAt) setUnreadCount((count) => count + 1);
    };
    const onChatRead = () => {
      const nowIso = new Date().toISOString();
      const unreadChatCount = notificationsRef.current.filter(
        (item) => !item.readAt && isChatNotification(item)
      ).length;
      if (unreadChatCount > 0) {
        setUnreadCount((count) => Math.max(0, count - unreadChatCount));
      }
      setNotifications((current) =>
        current.map((item) => (!item.readAt && isChatNotification(item) ? { ...item, readAt: nowIso } : item))
      );
      void loadNotifications();
    };
    window.addEventListener("taskmanager:notification", onNewNotification);
    window.addEventListener("taskmanager:notifications-chat-read", onChatRead);

    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(timer);
      window.removeEventListener("taskmanager:notification", onNewNotification);
      window.removeEventListener("taskmanager:notifications-chat-read", onChatRead);
    };
  }, [loadNotifications, user]);

  useEffect(() => {
    notificationsRef.current = notifications;
  }, [notifications]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setMeetingSoundEnabled(isMeetingNotificationSoundEnabled());
    }, 0);
    return () => window.clearTimeout(timer);
  }, [user?.id]);

  useEffect(() => {
    if (!meetingSoundEnabled || !user) return;
    const unlockSound = () => { void unlockMeetingNotificationSound(); };
    window.addEventListener("pointerdown", unlockSound);
    window.addEventListener("keydown", unlockSound);
    return () => {
      window.removeEventListener("pointerdown", unlockSound);
      window.removeEventListener("keydown", unlockSound);
    };
  }, [meetingSoundEnabled, user]);

  useEffect(() => {
    const supported = typeof window !== "undefined" &&
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window;
    const timer = window.setTimeout(() => {
      setPushSupported(supported);
    }, 0);
    if (!supported || !user) return () => window.clearTimeout(timer);
    void navigator.serviceWorker.getRegistration("/sw.js")
      .then((registration) => registration?.pushManager.getSubscription())
      .then(async (subscription) => {
        setPushEnabled(Boolean(subscription));
        if (subscription) {
          await API.post("/users/notifications/push-subscriptions", subscription.toJSON());
        }
      })
      .catch(() => setPushEnabled(false));
    return () => window.clearTimeout(timer);
  }, [user]);

  const enablePush = async () => {
    setPushError("");
    setPushBusy(true);
    try {
      if (!pushSupported) throw new Error("This browser does not support background notifications.");
      const permission = Notification.permission === "default"
        ? await Notification.requestPermission()
        : Notification.permission;
      if (permission !== "granted") throw new Error("Allow notifications in your browser to receive alerts when the app is closed.");

      const keyResponse = await API.get<{ data: { publicKey: string } }>("/users/notifications/push-public-key");
      const registration = await navigator.serviceWorker.register("/sw.js");
      const subscription = await registration.pushManager.getSubscription() ||
        await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: toApplicationServerKey(keyResponse.data.data.publicKey),
        });
      await API.post("/users/notifications/push-subscriptions", subscription.toJSON());
      setPushEnabled(true);
      toast.success("Browser notifications are enabled.");
    } catch (error: unknown) {
      const message = (error as { response?: { data?: { message?: string } }; message?: string })
        .response?.data?.message || (error as { message?: string }).message || "Could not enable browser notifications.";
      setPushError(message);
    } finally {
      setPushBusy(false);
    }
  };

  const toggleMeetingSound = async () => {
    if (meetingSoundEnabled) {
      disableMeetingNotificationSound();
      setMeetingSoundEnabled(false);
      return;
    }
    const enabled = await enableMeetingNotificationSound();
    if (!enabled) {
      toast.error("This browser could not enable meeting notification sound.");
      return;
    }
    setMeetingSoundEnabled(true);
  };

  const openNotification = async (notification: NotificationItem) => {
    if (!notification.readAt) {
      try {
        await API.patch(`/users/notifications/${notification.id}/read`);
        setNotifications((current) => current.map((item) => item.id === notification.id ? { ...item, readAt: new Date().toISOString() } : item));
        setUnreadCount((count) => Math.max(0, count - 1));
      } catch {
        // Still open the linked work item when marking the notification fails.
      }
    }
    setOpen(false);
    if (notification.link?.startsWith("/")) window.location.assign(notification.link);
  };

  if (!user) return null;

  return (
    <div className="notification-center">
      <button
        type="button"
        className="dashboard-notification-button"
        aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ""}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span aria-hidden="true">🔔</span>
        <span className="dashboard-notification-label">Notifications</span>
        {unreadCount > 0 && <span className="dashboard-notification-count">{unreadCount > 99 ? "99+" : unreadCount}</span>}
      </button>

      {open && (
        <section className="notification-panel" aria-label="Notifications">
          <header className="notification-panel-header">
            <div>
              <strong>Notifications</strong>
              <span>{unreadCount ? `${unreadCount} unread` : "You're all caught up"}</span>
            </div>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close notifications">×</button>
          </header>

          <div className="notification-panel-list">
            {notifications.length ? notifications.map((notification) => (
              <button
                type="button"
                key={notification.id}
                className={`notification-panel-item${notification.readAt ? "" : " is-unread"}`}
                onClick={() => void openNotification(notification)}
              >
                <span className="notification-panel-item-title">{notification.title}</span>
                <span className="notification-panel-item-message">{notification.message}</span>
                <time dateTime={notification.createdAt}>{dateLabel(notification.createdAt)}</time>
              </button>
            )) : <p className="notification-panel-empty">Task, ticket, and meeting updates will appear here.</p>}
          </div>

          <footer className="notification-panel-footer">
            <button type="button" onClick={() => void toggleMeetingSound()} aria-pressed={meetingSoundEnabled}>
              {meetingSoundEnabled ? "Meeting sound: on" : "Turn on meeting sound"}
            </button>
            <p>Sound plays while the app is open. With the app closed, notification sound follows your browser and device settings.</p>
            {pushEnabled ? (
              <span className="notification-push-enabled">✓ Browser notifications are on</span>
            ) : (
              <button type="button" onClick={() => void enablePush()} disabled={pushBusy || !pushSupported}>
                {pushBusy ? "Enabling…" : "Enable notifications when app is closed"}
              </button>
            )}
            {pushError && <p role="alert">{pushError}</p>}
            {!pushSupported && <p>This browser does not support background notifications.</p>}
          </footer>
        </section>
      )}
    </div>
  );
}
