"use client";

import ProtectedRoute from "@/components/ProtectedRoute";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/rbac";
import { navigationItems } from "@/lib/navConfig";
import { usePathname } from "next/navigation";
import WorkItemCreateActions from "@/components/WorkItemCreateActions";
import DeadlineRequests from "@/components/DeadlineRequests";
import WorkItemsTable from "@/components/WorkItemsTable";
import DashboardDirectory from "@/components/DashboardDirectory";
import TeamDirectory from "@/components/TeamDirectory";
import WorkspaceReports from "@/components/WorkspaceReports";
import MyReportsWorkspace from "@/components/MyReportsWorkspace";
import WorkspaceSettings from "@/components/WorkspaceSettings";
import WorkspaceProfile from "@/components/WorkspaceProfile";
import ProjectsDirectory from "@/components/ProjectsDirectory";
import AttendanceWorkspace from "@/components/AttendanceWorkspace";
import TeamAttendanceWorkspace from "@/components/TeamAttendanceWorkspace";

export default function DashboardSectionPage() {
  const { user } = useAuth();
  const pathname = usePathname();
  const item = navigationItems.find((entry) => entry.href === pathname);
  const permitted =
    !!user &&
    !!item &&
    item.allowedPositions.includes(user.position) &&
    can(user, item.permission);

  return (
    <ProtectedRoute>
      {permitted ? (
        <section className="dashboard-placeholder">
          {item.href === "/dashboard/all-tasks" || item.href === "/dashboard/all-tickets" ? (
            <>
              <div className="dashboard-page-header">
                <div>
                  <h1 className="dashboard-page-title">{item.href.endsWith("all-tasks") ? "All Tasks" : "All Tickets"}</h1>
                  <p className="dashboard-page-subtitle">{item.href.endsWith("all-tasks") ? "Tasks across the workspace. Use status tabs and filters to narrow the list." : "Tickets across the workspace. Use status tabs and filters to narrow the list."}</p>
                </div>
              </div>
              <WorkItemsTable fixedView={item.href.endsWith("all-tasks") ? "tasks" : "tickets"} />
            </>
          ) : item.href === "/dashboard/teams" || item.href === "/dashboard/members" ? (
            <DashboardDirectory mode={item.href.endsWith("teams") ? "teams" : "members"} />
          ) : item.href === "/dashboard/my-tasks" || item.href === "/dashboard/my-tickets" ? (
            <>
              <div className="dashboard-page-header"><div><h1 className="dashboard-page-title">{item.href.endsWith("my-tasks") ? "My Tasks" : "My Tickets"}</h1><p className="dashboard-page-subtitle">Work assigned to you, sorted by due date.</p></div></div>
              <WorkItemsTable fixedView={item.href.endsWith("my-tasks") ? "tasks" : "tickets"} initialAssignedTo={user?.id} />
            </>
          ) : item.href === "/dashboard/team-tasks" || item.href === "/dashboard/team-tickets" ? (
            <>
              <div className="dashboard-page-header"><div><h1 className="dashboard-page-title">{item.label}</h1><p className="dashboard-page-subtitle">Work items visible in your team scope.</p></div></div>
              <WorkItemsTable fixedView={item.href.endsWith("team-tasks") ? "tasks" : "tickets"} />
            </>
          ) : item.href === "/dashboard/my-team" ? (
            <TeamDirectory />
          ) : item.href === "/dashboard/projects" ? (
            <ProjectsDirectory />
          ) : item.href === "/dashboard/reports" ? (
            <WorkspaceReports />
          ) : item.href === "/dashboard/my-reports" ? (
            <MyReportsWorkspace />
          ) : item.href === "/dashboard/settings" ? (
            <WorkspaceSettings />
          ) : item.href === "/dashboard/profile" ? (
            <WorkspaceProfile />
          ) : item.href === "/dashboard/create-task" ? (
            <>
              <h1 className="dashboard-page-title">Create task</h1>
              <p className="dashboard-page-subtitle">
                Add a title, assignee and due date. Choosing a project is optional.
              </p>
              <div className="dashboard-create-route-action">
                <WorkItemCreateActions initialDialog="task" />
              </div>
            </>
          ) : item.href === "/dashboard/deadline-requests" ? (
            <DeadlineRequests />
          ) : item.href === "/dashboard/attendance" ? (
            <AttendanceWorkspace />
          ) : item.href === "/dashboard/team-attendance" ? (
            <TeamAttendanceWorkspace />
          ) : (
            <>
              <h1 className="dashboard-page-title">{item.label}</h1>
              <p className="dashboard-page-subtitle">
                This section is coming soon.
              </p>
            </>
          )}
        </section>
      ) : (
        <section className="dashboard-placeholder" role="alert">
          <h1 className="dashboard-page-title">403 · Access denied</h1>
          <p className="dashboard-page-subtitle">
            You do not have permission to access this section.
          </p>
        </section>
      )}
    </ProtectedRoute>
  );
}
