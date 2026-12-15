"use client";

import { useParams } from "next/navigation";
import ProtectedRoute from "@/components/ProtectedRoute";
import ProjectDetailsWorkspace from "@/components/ProjectDetailsWorkspace";

export default function ProjectDetailPage() {
  const params = useParams<{ id: string }>();
  const projectId = String(params?.id || "");

  return (
    <ProtectedRoute>
      <ProjectDetailsWorkspace projectId={projectId} />
    </ProtectedRoute>
  );
}
