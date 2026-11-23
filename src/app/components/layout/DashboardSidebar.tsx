import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { LogOut, Menu, X, ChevronRight, Database } from "lucide-react";
import { toast } from "sonner";
import { useApp } from "../../context/AppContext";
import { useConfirm } from "../../lib/useConfirm";
import { supabase, isSupabaseConfigured } from "../../lib/supabase";
import { NotificationBell } from "../notifications/NotificationBell";
import cnnhsLogo from "../../assets/CNNHS_Logo1.png";
import {
  chiefTopItems,
  sslgAdviserTopItems,
  getUserNavItems,
  getUserPortalLabel,
  getUserRoleTitle,
} from "./roleNav";

export function DashboardSidebar() {
  const { currentUser, setCurrentUser, candidates, electionPeriod, students, refreshData } = useApp();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [seeding, setSeeding] = useState(false);

  if (!currentUser || !currentUser.role) return null;

  const isChief = currentUser.role === "admin" && currentUser.commissionerRole === "chief";
  const isSslgAdviser = currentUser.role === "sslg_adviser";
  // 130: only the Commissioner of Electoral Board gets the seed-injection
  // shortcut (the co-commissioner carries the same commissioner_role).
  const isElectoralBoard =
    currentUser.role === "admin" && currentUser.commissionerRole === "electoral_board";

  const navItems = getUserNavItems(currentUser);
  const portalLabel = getUserPortalLabel(currentUser);

  const hasApprovedCandidacy = candidates.some((c) => c.studentId === currentUser?.id && c.status === "approved");
  const hasCandidacy = candidates.some((c) => c.studentId === currentUser?.id);

  // 072/073: the signed-in user's photo (when set) instead of the initial.
  // Students resolve theirs off the students list (live after an upload);
  // staff read it off currentUser (073 profile RPC refresh).  `students`
  // is absent in some test stubs, hence ?.  Photo-less users keep the
  // initial.
  const avatarPictureUrl =
    currentUser.role === "student"
      ? students?.find((s) => s.id === currentUser.id)?.profilePictureUrl
      : currentUser.profilePictureUrl;

  const logoutConfirm = useConfirm({
    title: "Logout?",
    description: "Are you sure you want to logout of the voting system?",
    confirmText: "Logout",
    cancelText: "Cancel",
    destructive: true,
  });

  const handleLogout = async () => {
    const ok = await logoutConfirm.confirm();
    if (!ok) return;
    if (isSupabaseConfigured && supabase) {
      await supabase.auth.signOut();
    }
    setCurrentUser(null);
    navigate("/");
  };

  // 130: inject the extra-parties seed (AZ/seed_extra_parties_and_candidates.sql)
  // into the ACTIVE election period.  The batch itself lives in the
  // seed_extra_parties_rpc migration — one RPC call is one transaction, so a
  // failure anywhere rolls the whole thing back and nothing is ever deleted.
  const seedConfirm = useConfirm({
    title: "Inject seed data?",
    description: "Are you sure you want to inject the seed data into the active election period?",
    confirmText: "Inject seed data",
    cancelText: "Cancel",
    destructive: true,
  });

  const handleSeedParties = async () => {
    const ok = await seedConfirm.confirm({
      description: (
        <>
          This adds <strong>3 parties</strong> and <strong>46 candidates</strong> to the active
          election period{electionPeriod.schoolYear ? ` (${electionPeriod.schoolYear})` : ""}.
          Nothing is deleted, and the whole batch is all-or-nothing — if anything fails, nothing is
          written.
        </>
      ),
    });
    if (!ok) return;
    if (!isSupabaseConfigured || !supabase) {
      toast.error("Supabase is not configured.");
      return;
    }
    const periodId = electionPeriod.id ?? null;
    if (!periodId) {
      toast.error("No active election period found. Create an election period first.");
      return;
    }
    setSeeding(true);
    try {
      const { data, error } = await supabase.rpc("seed_extra_parties_rpc", {
        p_election_period_id: periodId,
      });
      if (error) {
        toast.error(error.message || "Failed to inject the seed data.");
        return;
      }
      const result = (data ?? {}) as {
        new_parties?: number;
        new_candidates?: number;
        // 142: {party name: hex} for the injected parties' ballot colors.
        party_colors?: Record<string, string | null>;
      };
      // Auto-refresh: the RPC just wrote rows server-side, so re-pull every
      // list from Supabase — Parties/Candidates pages show the injected rows
      // at once instead of after a manual page reload.  Best-effort: the
      // batch is already committed, so a failed refresh must not mask the
      // success; the next login or load re-fetches anyway.
      try {
        await refreshData?.();
      } catch {
        // ignore — the seed data is committed and will appear on next load.
      }
      // 142: the RPC reports the ballot colors it wrote alongside the counts
      // — surface that so the commissioner can see the injection carries the
      // same colors the AZ seed writes.  An older RPC (142 not yet applied)
      // returns no party_colors, so the toast stays as it was.
      const coloredParties = result.party_colors
        ? Object.values(result.party_colors).filter(Boolean).length
        : 0;
      toast.success(
        `Seed data injected: ${result.new_parties ?? 3} parties` +
          (coloredParties > 0 ? " (with ballot colors)" : "") +
          ` and ${result.new_candidates ?? 46} candidates added to the active election period.`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to inject the seed data.");
    } finally {
      setSeeding(false);
    }
  };

  const SidebarContent = () => (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Header */}
      <div className="p-5 border-b border-white/10">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-white/20 flex items-center justify-center text-white font-bold text-sm flex-shrink-0 overflow-hidden">
            {avatarPictureUrl ? (
              <img src={avatarPictureUrl} alt="" className="w-10 h-10 object-cover" />
            ) : (
              currentUser.name.charAt(0)
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-white text-sm font-medium truncate">{currentUser.name}</div>
            <div className="text-white/60 text-xs">{getUserRoleTitle(currentUser)}</div>
          </div>
          <NotificationBell align="left" />
        </div>
      </div>

      {/* Portal Label */}
      <div className="px-5 pt-5 pb-2">
        <span className="text-white/40 text-xs uppercase tracking-widest">{portalLabel}</span>
      </div>

      {/* Nav Items */}
      <nav className="flex-1 px-3 space-y-1 overflow-y-auto pb-4">
        {isChief || isSslgAdviser ? (
          <>
            {(isChief ? chiefTopItems : sslgAdviserTopItems).map((item) => {
              const active = location.pathname === item.href;
              return (
                <Link
                  key={item.href}
                  to={item.href}
                  onClick={() => setMobileOpen(false)}
                  className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all text-sm ${
                    active
                      ? "bg-white text-[#5C0102] font-medium shadow-sm"
                      : "text-white/80 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <span className={active ? "text-[#5C0102]" : ""}>{item.icon}</span>
                  <span>{item.label}</span>
                  {active && <ChevronRight size={14} className="ml-auto" />}
                </Link>
              );
            })}
          </>
        ) : (
          navItems
            .filter((item) => {
              if (currentUser.role === "student" && item.href === "/student/candidates" && !hasCandidacy && !electionPeriod.officialListPosted) {
                return false;
              }
              if (currentUser.role === "student" && item.href === "/student/candidates" && hasApprovedCandidacy) {
                return true;
              }
              return true;
            })
            .map((item) => {
              const active = location.pathname === item.href;
              return (
                <Link
                  key={item.href}
                  to={item.href}
                  onClick={() => setMobileOpen(false)}
                  className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all text-sm ${
                    active
                      ? "bg-white text-[#5C0102] font-medium shadow-sm"
                      : "text-white/80 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <span className={active ? "text-[#5C0102]" : ""}>{item.icon}</span>
                  <span>{item.label}</span>
                  {active && <ChevronRight size={14} className="ml-auto" />}
                </Link>
              );
            })
        )}
      </nav>

      {/* Footer */}
      <div className="p-3 border-t border-white/10">
        {isElectoralBoard && (
          <button
            onClick={handleSeedParties}
            disabled={seeding}
            className="flex items-center gap-3 px-3 py-2.5 w-full rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-all text-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Database size={18} />
            <span>{seeding ? "Injecting seed data…" : "Inject seed data"}</span>
          </button>
        )}
        <button
          onClick={handleLogout}
          className="flex items-center gap-3 px-3 py-2.5 w-full rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-all text-sm"
        >
          <LogOut size={18} />
          <span>Logout</span>
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Sidebar */}
      <aside
        className="hidden lg:flex flex-col w-64 h-screen flex-shrink-0 sticky top-0"
        style={{ backgroundColor: "#5C0102" }}
      >
        {/* Logo */}
        <div className="p-5 border-b border-white/10">
          <Link to="/" className="flex items-center gap-2">
            <img src={cnnhsLogo} alt="CNNHS Logo" className="w-8 h-8 rounded-full object-cover flex-shrink-0" />
            <div>
              <div className="text-white text-xs font-bold leading-tight">Camarines Norte NHS</div>
              <div className="text-white/50 text-xs">Voting System</div>
            </div>
          </Link>
        </div>
        <SidebarContent />
      </aside>

      {/* Mobile Top Bar */}
      <div
        className="lg:hidden fixed top-0 left-0 right-0 z-40 flex items-center justify-between px-4 h-14 shadow-md"
        style={{ backgroundColor: "#5C0102" }}
      >
        <Link to="/" className="flex items-center gap-2">
          <img src={cnnhsLogo} alt="CNNHS Logo" className="w-7 h-7 rounded-full object-cover" />
          <span className="text-white text-sm font-bold">Voting System</span>
        </Link>
        <div className="flex items-center gap-1">
          <NotificationBell />
          <button onClick={() => setMobileOpen(true)} className="text-white p-1">
            <Menu size={22} />
          </button>
        </div>
      </div>

      {/* Mobile Sidebar Overlay */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div className="absolute inset-0 bg-black/50" onClick={() => setMobileOpen(false)} />
          <aside
            className="relative w-72 flex flex-col h-full shadow-xl"
            style={{ backgroundColor: "#5C0102" }}
          >
            <div className="p-4 border-b border-white/10 flex items-center justify-between">
              <Link to="/" className="flex items-center gap-2" onClick={() => setMobileOpen(false)}>
                <img src={cnnhsLogo} alt="CNNHS Logo" className="w-7 h-7 rounded-full object-cover" />
                <span className="text-white text-sm font-bold">Voting System</span>
              </Link>
              <button onClick={() => setMobileOpen(false)} className="text-white/70 hover:text-white">
                <X size={20} />
              </button>
            </div>
            <SidebarContent />
          </aside>
        </div>
      )}
      {logoutConfirm.dialog}
      {seedConfirm.dialog}
    </>
  );
}