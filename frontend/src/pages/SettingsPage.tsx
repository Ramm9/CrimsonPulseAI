import { useState, useEffect } from 'react'
import {
  Settings,
  User,
  Building,
  Users,
  Bell,
  Sliders,
  Palette,
  Save,
  Plus,
  Trash2,
  Loader2,
  Lock,
} from 'lucide-react'
import { Modal } from '@/components/shared/Modal'
import { formatRelativeTime } from '@/utils/helpers'
import { useAppStore } from '@/store/appStore'
import { authService } from '@/services/authService'
import { organizationService } from '@/services/organizationService'
import type { User as UserType, Organization, TeamMember } from '@/types'

type SettingsTab =
  | 'profile'
  | 'workspace'
  | 'team'
  | 'notifications'
  | 'alerts'
  | 'appearance'

export function SettingsPage() {
  const { addToast, theme, setTheme } = useAppStore()
  const [activeTab, setActiveTab] = useState<SettingsTab>('profile')
  const [loading, setLoading] = useState(true)
  const [savingSection, setSavingSection] = useState<string | null>(null)

  const [currentUser, setCurrentUser] = useState<UserType | null>(null)
  const [organization, setOrganization] = useState<Organization | null>(null)

  // Profile state
  const [profileName, setProfileName] = useState('')
  const [profileEmail, setProfileEmail] = useState('')

  // Password change modal/form
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')

  // Workspace state
  const [wsName, setWsName] = useState('')
  const [wsRetention, setWsRetention] = useState('30')
  const [wsDefaultEnv, setWsDefaultEnv] = useState('development')

  // Notification toggles
  const [notifyCritical, setNotifyCritical] = useState(true)
  const [notifyAnomaly, setNotifyAnomaly] = useState(true)
  const [notifySlack, setNotifySlack] = useState(false)
  const [notifyWeekly, setNotifyWeekly] = useState(false)
  const [notifyDeploy, setNotifyDeploy] = useState(true)

  // Alert thresholds
  const [errorThreshold, setErrorThreshold] = useState('5.0')
  const [latencyThreshold, setLatencyThreshold] = useState('500')
  const [anomalyThreshold, setAnomalyThreshold] = useState('0.75')
  const [autoCreateIncident, setAutoCreateIncident] = useState(true)

  // Appearance
  const [timeFormat, setTimeFormat] = useState('24h')
  const [dateFormat, setDateFormat] = useState('YYYY-MM-DD')

  // Team state
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([])
  const [inviteModalOpen, setInviteModalOpen] = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<'admin' | 'developer' | 'viewer'>('developer')
  const [inviting, setInviting] = useState(false)
  const [removingMemberId, setRemovingMemberId] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    async function loadSettingsData() {
      setLoading(true)
      try {
        const [userRes, orgRes, membersRes] = await Promise.allSettled([
          authService.getCurrentUser(),
          organizationService.getCurrentOrganization(),
          organizationService.getMembers(),
        ])
        if (!active) return

        if (userRes.status === 'fulfilled' && userRes.value) {
          setCurrentUser(userRes.value)
          setProfileName(userRes.value.name)
          setProfileEmail(userRes.value.email)
        }

        if (orgRes.status === 'fulfilled' && orgRes.value) {
          const org = orgRes.value
          setOrganization(org)
          setWsName(org.name)
          setWsRetention(String(org.retentionDays ?? org.retention_days ?? 30))

          const prefs = org.preferences || {}
          if (prefs.workspace?.defaultEnvironment) {
            setWsDefaultEnv(String(prefs.workspace.defaultEnvironment))
          }
          if (prefs.notifications) {
            setNotifyCritical(prefs.notifications.criticalIncidents ?? true)
            setNotifyAnomaly(prefs.notifications.anomalyAlerts ?? true)
            setNotifySlack(prefs.notifications.slackForwarding ?? false)
            setNotifyDeploy(prefs.notifications.deployCorrelation ?? true)
            setNotifyWeekly(prefs.notifications.weeklyDigest ?? false)
          }
          if (prefs.alerts) {
            if (prefs.alerts.errorRateThreshold !== undefined) {
              setErrorThreshold(String(prefs.alerts.errorRateThreshold))
            }
            if (prefs.alerts.latencyCeilingMs !== undefined) {
              setLatencyThreshold(String(prefs.alerts.latencyCeilingMs))
            }
            if (prefs.alerts.anomalyScoreThreshold !== undefined) {
              setAnomalyThreshold(String(prefs.alerts.anomalyScoreThreshold))
            }
            if (prefs.alerts.autoCreateIncident !== undefined) {
              setAutoCreateIncident(Boolean(prefs.alerts.autoCreateIncident))
            }
          }
          if (prefs.appearance) {
            if (
              (prefs.appearance.theme === 'light' || prefs.appearance.theme === 'dark') &&
              !localStorage.getItem('cp_theme')
            ) {
              setTheme(prefs.appearance.theme)
            }
            if (prefs.appearance.timeFormat) setTimeFormat(String(prefs.appearance.timeFormat))
            if (prefs.appearance.dateFormat) setDateFormat(String(prefs.appearance.dateFormat))
          }
        }

        if (membersRes.status === 'fulfilled' && Array.isArray(membersRes.value)) {
          setTeamMembers(membersRes.value)
        }
      } finally {
        if (active) setLoading(false)
      }
    }
    loadSettingsData()
    return () => {
      active = false
    }
  }, [])

  const myOrgMembership = teamMembers.find(
    (m) => m.email === currentUser?.email || (m.userId && m.userId === currentUser?.id),
  )
  const effectiveRole = (myOrgMembership?.role || currentUser?.role || 'viewer').toLowerCase()
  const canManageOrg = effectiveRole === 'owner' || effectiveRole === 'admin'

  const handleSave = async (section: string) => {
    setSavingSection(section)
    try {
      if (section === 'Profile') {
        const updated = await authService.updateCurrentUser({
          name: profileName.trim(),
          email: profileEmail.trim(),
        })
        setCurrentUser(updated)
        setProfileName(updated.name)
        setProfileEmail(updated.email)
      } else if (section === 'Workspace') {
        const updatedOrg = await organizationService.updateCurrentOrganization({
          name: wsName.trim(),
          retentionDays: Number(wsRetention) || 30,
          preferences: {
            workspace: { defaultEnvironment: wsDefaultEnv },
          },
        })
        setOrganization(updatedOrg)
      } else if (section === 'Notification') {
        const updatedOrg = await organizationService.updateCurrentOrganization({
          preferences: {
            notifications: {
              criticalIncidents: notifyCritical,
              anomalyAlerts: notifyAnomaly,
              slackForwarding: notifySlack,
              deployCorrelation: notifyDeploy,
              weeklyDigest: notifyWeekly,
            },
          },
        })
        setOrganization(updatedOrg)
      } else if (section === 'Alert Thresholds') {
        const updatedOrg = await organizationService.updateCurrentOrganization({
          preferences: {
            alerts: {
              errorRateThreshold: parseFloat(errorThreshold) || 5.0,
              latencyCeilingMs: parseInt(latencyThreshold, 10) || 500,
              anomalyScoreThreshold: parseFloat(anomalyThreshold) || 0.75,
              autoCreateIncident,
            },
          },
        })
        setOrganization(updatedOrg)
      } else if (section === 'Appearance') {
        const updatedOrg = await organizationService.updateCurrentOrganization({
          preferences: {
            appearance: {
              theme,
              timeFormat,
              dateFormat,
            },
          },
        })
        setOrganization(updatedOrg)
      }

      addToast({
        id: Math.random().toString(),
        type: 'success',
        title: 'Preferences Saved',
        message: `${section} settings persisted to PostgreSQL`,
      })
    } catch (err: any) {
      addToast({
        id: Math.random().toString(),
        type: 'error',
        title: 'Save Failed',
        message: err.message || `Could not save ${section} settings.`,
      })
    } finally {
      setSavingSection(null)
    }
  }

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!oldPassword || !newPassword) return
    setSavingSection('Password')
    try {
      await authService.changePassword(oldPassword, newPassword)
      setOldPassword('')
      setNewPassword('')
      addToast({
        id: Math.random().toString(),
        type: 'success',
        title: 'Password Updated',
        message: 'Your account password has been updated.',
      })
    } catch (err: any) {
      addToast({
        id: Math.random().toString(),
        type: 'error',
        title: 'Password Change Failed',
        message: err.message || 'Could not update password.',
      })
    } finally {
      setSavingSection(null)
    }
  }

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!inviteEmail.trim()) return

    try {
      setInviting(true)
      const created = await organizationService.inviteMember(inviteEmail.trim(), inviteRole)
      setTeamMembers((prev) => [...prev, created])
      setInviteEmail('')
      setInviteModalOpen(false)
      addToast({
        id: Math.random().toString(),
        type: 'success',
        title: 'Member Added',
        message: `${created.email} added as ${created.role}`,
      })
    } catch (err: any) {
      addToast({
        id: Math.random().toString(),
        type: 'error',
        title: 'Invitation Failed',
        message: err.message || 'Could not invite member.',
      })
    } finally {
      setInviting(false)
    }
  }

  const removeMember = async (id: string) => {
    try {
      setRemovingMemberId(id)
      await organizationService.removeMember(id)
      setTeamMembers((prev) => prev.filter((m) => m.id !== id))
      addToast({
        id: Math.random().toString(),
        type: 'info',
        title: 'Member Removed',
        message: 'Team member has been removed from organization',
      })
    } catch (err: any) {
      addToast({
        id: Math.random().toString(),
        type: 'error',
        title: 'Remove Failed',
        message: err.message || 'Could not remove member.',
      })
    } finally {
      setRemovingMemberId(null)
    }
  }

  const profileInitials = (profileName || currentUser?.name || currentUser?.email || 'U')
    .split(/\s+/)
    .map((part) => part[0]?.toUpperCase())
    .slice(0, 2)
    .join('')

  const navItems: { id: SettingsTab; label: string; icon: typeof User }[] = [
    { id: 'profile', label: 'My Profile', icon: User },
    { id: 'workspace', label: 'Workspace', icon: Building },
    { id: 'team', label: 'Team Members', icon: Users },
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'alerts', label: 'Alert Thresholds', icon: Sliders },
    { id: 'appearance', label: 'Appearance', icon: Palette },
  ]

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-cp-text sm:text-3xl flex items-center gap-2.5">
          <Settings className="h-7 w-7 text-cp-crimson" />
          Settings
        </h1>
        <p className="text-sm text-cp-text-secondary">
          Configure organization preferences, member permissions, anomaly sensitivity, and notification delivery
        </p>
      </div>

      {/* Main Two-Column Layout */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-4">
        {/* Navigation Sidebar */}
        <div className="lg:col-span-1 rounded-xl border border-cp-border bg-cp-card p-3 space-y-1">
          {navItems.map((item) => {
            const isActive = activeTab === item.id
            const Icon = item.icon
            return (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-xs font-semibold transition-all ${
                  isActive
                    ? 'bg-cp-crimson text-white shadow-sm'
                    : 'text-cp-text-secondary hover:bg-cp-elevated hover:text-cp-text'
                }`}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </button>
            )
          })}
        </div>

        {/* Content Pane */}
        <div className="lg:col-span-3">
          {/* PROFILE */}
          {activeTab === 'profile' && (
            <div className="space-y-6">
              <div className="rounded-xl border border-cp-border bg-cp-card p-6 space-y-6">
                <h3 className="text-base font-semibold text-cp-text">Personal Profile</h3>
                {loading ? (
                  <div className="flex items-center gap-2 text-xs text-cp-text-secondary">
                    <Loader2 className="h-4 w-4 animate-spin text-cp-crimson" /> Loading profile...
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-4">
                      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-cp-crimson text-xl font-bold text-white">
                        {profileInitials}
                      </div>
                      <div>
                        <h4 className="text-sm font-semibold text-cp-text">{profileName || 'Workspace Member'}</h4>
                        <p className="text-xs text-cp-text-secondary capitalize">
                          Organization {effectiveRole} • {organization?.name || 'Workspace'}
                        </p>
                      </div>
                    </div>

                    <div className="space-y-4 max-w-md">
                      <div>
                        <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                          Full Name
                        </label>
                        <input
                          type="text"
                          value={profileName}
                          onChange={(e) => setProfileName(e.target.value)}
                          className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                          Email Address
                        </label>
                        <input
                          type="email"
                          value={profileEmail}
                          onChange={(e) => setProfileEmail(e.target.value)}
                          className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                          Role
                        </label>
                        <input
                          type="text"
                          readOnly
                          value={`Organization ${effectiveRole.charAt(0).toUpperCase() + effectiveRole.slice(1)}`}
                          className="w-full rounded-lg border border-cp-border bg-cp-elevated px-3 py-2 text-xs text-cp-text-secondary cursor-not-allowed"
                        />
                      </div>

                      <button
                        type="button"
                        onClick={() => handleSave('Profile')}
                        disabled={savingSection === 'Profile'}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-4 py-2 text-xs font-semibold text-white hover:bg-cp-red transition-colors disabled:opacity-50"
                      >
                        <Save className="h-4 w-4" />
                        {savingSection === 'Profile' ? 'Saving...' : 'Save Profile'}
                      </button>
                    </div>
                  </>
                )}
              </div>

              <form onSubmit={handlePasswordChange} className="rounded-xl border border-cp-border bg-cp-card p-6 space-y-4 max-w-xl">
                <h3 className="text-base font-semibold text-cp-text flex items-center gap-2">
                  <Lock className="h-4 w-4 text-cp-crimson" /> Change Password
                </h3>
                <div className="space-y-3 max-w-md">
                  <div>
                    <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                      Current Password
                    </label>
                    <input
                      type="password"
                      value={oldPassword}
                      onChange={(e) => setOldPassword(e.target.value)}
                      className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                      New Password (min 8 characters)
                    </label>
                    <input
                      type="password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      minLength={8}
                      className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson"
                      required
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingSection === 'Password'}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-elevated px-4 py-2 text-xs font-semibold text-cp-text hover:bg-cp-border transition-colors disabled:opacity-50"
                  >
                    {savingSection === 'Password' ? 'Updating...' : 'Update Password'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* WORKSPACE */}
          {activeTab === 'workspace' && (
            <div className="rounded-xl border border-cp-border bg-cp-card p-6 space-y-6">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold text-cp-text">Workspace Settings</h3>
                {organization?.plan && (
                  <span className="rounded-full bg-cp-elevated px-2.5 py-0.5 text-[11px] font-mono uppercase text-cp-text-secondary">
                    Plan: {organization.plan}
                  </span>
                )}
              </div>

              <div className="space-y-4 max-w-md">
                <div>
                  <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                    Workspace Name
                  </label>
                  <input
                    type="text"
                    value={wsName}
                    onChange={(e) => setWsName(e.target.value)}
                    disabled={!canManageOrg}
                    className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson disabled:opacity-60"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                    Workspace Slug
                  </label>
                  <input
                    type="text"
                    readOnly
                    value={organization?.slug || 'workspace'}
                    className="w-full rounded-lg border border-cp-border bg-cp-elevated px-3 py-2 text-xs font-mono text-cp-text-secondary"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                    Telemetry Retention Period
                  </label>
                  <select
                    value={wsRetention}
                    onChange={(e) => setWsRetention(e.target.value)}
                    disabled={!canManageOrg}
                    className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson disabled:opacity-60"
                  >
                    <option value="14">14 Days (Standard)</option>
                    <option value="30">30 Days (Pro Plan)</option>
                    <option value="90">90 Days (Enterprise)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                    Default Active Environment
                  </label>
                  <select
                    value={wsDefaultEnv}
                    onChange={(e) => setWsDefaultEnv(e.target.value)}
                    disabled={!canManageOrg}
                    className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson disabled:opacity-60"
                  >
                    <option value="production">Production</option>
                    <option value="staging">Staging</option>
                    <option value="development">Development</option>
                  </select>
                </div>

                {!canManageOrg && (
                  <p className="text-[11px] text-amber-400">
                    Only organization owners and admins can modify workspace configuration.
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => handleSave('Workspace')}
                  disabled={!canManageOrg || savingSection === 'Workspace'}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-4 py-2 text-xs font-semibold text-white hover:bg-cp-red transition-colors disabled:opacity-50"
                >
                  <Save className="h-4 w-4" />
                  {savingSection === 'Workspace' ? 'Saving...' : 'Save Workspace'}
                </button>
              </div>
            </div>
          )}

          {/* TEAM MEMBERS */}
          {activeTab === 'team' && (
            <div className="rounded-xl border border-cp-border bg-cp-card p-6 space-y-6">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="text-base font-semibold text-cp-text">Team Members ({teamMembers.length})</h3>
                  <p className="text-xs text-cp-text-secondary">
                    Manage access credentials and role authorizations for {organization?.name || 'your organization'}
                  </p>
                </div>
                {canManageOrg && (
                  <button
                    type="button"
                    onClick={() => setInviteModalOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-3.5 py-2 text-xs font-semibold text-white hover:bg-cp-red transition-colors self-start sm:self-auto"
                  >
                    <Plus className="h-3.5 w-3.5" /> Invite Member
                  </button>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-cp-border bg-cp-secondary/80 text-cp-text-secondary uppercase">
                    <tr>
                      <th className="py-2.5 px-4">Member</th>
                      <th className="py-2.5 px-4">Role</th>
                      <th className="py-2.5 px-4 text-right">Joined</th>
                      <th className="py-2.5 px-4 text-center">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-cp-border/40">
                    {teamMembers.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-8 px-4 text-center text-xs text-cp-text-secondary">
                          No members loaded yet.
                        </td>
                      </tr>
                    ) : (
                      teamMembers.map((m) => {
                        const isSelf = m.email === currentUser?.email || m.userId === currentUser?.id
                        const isOwner = m.role.toLowerCase() === 'owner'
                        return (
                          <tr key={m.id} className="hover:bg-cp-elevated/40">
                            <td className="py-3 px-4">
                              <div className="font-semibold text-cp-text">
                                {m.name} {isSelf ? <span className="text-[10px] text-cp-crimson">(You)</span> : null}
                              </div>
                              <div className="text-cp-text-secondary font-mono text-[11px]">{m.email}</div>
                            </td>
                            <td className="py-3 px-4">
                              <span className="rounded-full bg-cp-elevated px-2 py-0.5 font-mono text-[10px] capitalize text-cp-text">
                                {m.role}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-right text-cp-text-secondary">
                              {m.joinedAt ? formatRelativeTime(m.joinedAt) : 'Active'}
                            </td>
                            <td className="py-3 px-4 text-center">
                              {canManageOrg && !isOwner && !isSelf && (
                                <button
                                  type="button"
                                  onClick={() => removeMember(m.id)}
                                  disabled={removingMemberId === m.id}
                                  className="rounded p-1 text-cp-text-secondary hover:text-cp-critical hover:bg-cp-card transition-colors disabled:opacity-50"
                                  title="Remove member"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              )}
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* NOTIFICATIONS */}
          {activeTab === 'notifications' && (
            <div className="rounded-xl border border-cp-border bg-cp-card p-6 space-y-6">
              <h3 className="text-base font-semibold text-cp-text">Notification Channels</h3>
              <div className="space-y-4">
                {[
                  {
                    label: 'Critical Incident Alerts',
                    desc: 'Immediate dispatch on outage or P95 degradation exceeding SLA',
                    state: notifyCritical,
                    setState: setNotifyCritical,
                  },
                  {
                    label: 'Anomaly Intelligence Alerts',
                    desc: 'Notify when ML models flag unusual API distribution shifts',
                    state: notifyAnomaly,
                    setState: setNotifyAnomaly,
                  },
                  {
                    label: 'Slack Webhook Forwarding',
                    desc: 'Broadcast correlated incident cards directly into #api-incidents',
                    state: notifySlack,
                    setState: setNotifySlack,
                  },
                  {
                    label: 'Deployment Correlation Notices',
                    desc: 'Notify when a new release tag coincides with an error surge',
                    state: notifyDeploy,
                    setState: setNotifyDeploy,
                  },
                  {
                    label: 'Weekly Engineering Digest',
                    desc: 'Summary report of total requests, latency percentiles, and solved tickets',
                    state: notifyWeekly,
                    setState: setNotifyWeekly,
                  },
                ].map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between rounded-lg border border-cp-border/50 bg-cp-secondary p-4"
                  >
                    <div>
                      <div className="text-xs font-semibold text-cp-text">{item.label}</div>
                      <div className="text-[11px] text-cp-text-secondary">{item.desc}</div>
                    </div>
                    <button
                      onClick={() => item.setState(!item.state)}
                      className={`h-5 w-9 rounded-full transition-colors relative ${
                        item.state ? 'bg-cp-crimson' : 'bg-cp-elevated'
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${
                          item.state ? 'left-4' : 'left-0.5'
                        }`}
                      />
                    </button>
                  </div>
                ))}

                <button
                  type="button"
                  onClick={() => handleSave('Notification')}
                  disabled={!canManageOrg || savingSection === 'Notification'}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-4 py-2 text-xs font-semibold text-white hover:bg-cp-red transition-colors disabled:opacity-50"
                >
                  <Save className="h-4 w-4" /> {savingSection === 'Notification' ? 'Saving...' : 'Save Preferences'}
                </button>
              </div>
            </div>
          )}

          {/* ALERT THRESHOLDS */}
          {activeTab === 'alerts' && (
            <div className="rounded-xl border border-cp-border bg-cp-card p-6 space-y-6">
              <h3 className="text-base font-semibold text-cp-text">SLA & Incident Thresholds</h3>
              <div className="space-y-4 max-w-md">
                <div>
                  <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                    Error Rate Threshold (%)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    value={errorThreshold}
                    onChange={(e) => setErrorThreshold(e.target.value)}
                    className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs font-mono text-cp-text focus:outline-none focus:border-cp-crimson"
                  />
                  <span className="text-[10px] text-cp-text-secondary mt-1 block">
                    Trigger warning when 4xx/5xx responses exceed this percentage
                  </span>
                </div>

                <div>
                  <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                    P95 Latency Ceiling (ms)
                  </label>
                  <input
                    type="number"
                    value={latencyThreshold}
                    onChange={(e) => setLatencyThreshold(e.target.value)}
                    className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs font-mono text-cp-text focus:outline-none focus:border-cp-crimson"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                    Anomaly Score Threshold (0.00 - 1.00)
                  </label>
                  <span className="text-[10px] text-cp-text-secondary block mb-1.5">
                    Isolation Forest decision threshold for anomaly alerts (recommended: 0.70)
                  </span>
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    max="1"
                    value={anomalyThreshold}
                    onChange={(e) => setAnomalyThreshold(e.target.value)}
                    className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs font-mono text-cp-text focus:outline-none focus:border-cp-crimson"
                  />
                </div>

                <div className="flex items-center justify-between rounded-lg border border-cp-border/50 bg-cp-secondary p-3">
                  <div>
                    <span className="text-xs font-semibold text-cp-text block">
                      Auto-Create Incident on Critical Anomaly
                    </span>
                    <span className="text-[10px] text-cp-text-secondary">
                      Automatically escalate anomalies exceeding the score threshold to incident triage
                    </span>
                  </div>
                  <button
                    onClick={() => setAutoCreateIncident(!autoCreateIncident)}
                    className={`h-5 w-9 rounded-full transition-colors relative ${
                      autoCreateIncident ? 'bg-cp-crimson' : 'bg-cp-elevated'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${
                        autoCreateIncident ? 'left-4' : 'left-0.5'
                      }`}
                    />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => handleSave('Alert Thresholds')}
                  disabled={!canManageOrg || savingSection === 'Alert Thresholds'}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-4 py-2 text-xs font-semibold text-white hover:bg-cp-red transition-colors disabled:opacity-50"
                >
                  <Save className="h-4 w-4" /> {savingSection === 'Alert Thresholds' ? 'Saving...' : 'Save Thresholds'}
                </button>
              </div>
            </div>
          )}

          {/* APPEARANCE */}
          {activeTab === 'appearance' && (
            <div className="rounded-xl border border-cp-border bg-cp-card p-6 space-y-6">
              <h3 className="text-base font-semibold text-cp-text">Display & Locale Preferences</h3>

              <div className="space-y-4 max-w-md">
                <div>
                  <label className="block text-xs font-medium text-cp-text-secondary mb-2">Theme</label>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setTheme('dark')}
                      aria-pressed={theme === 'dark'}
                      className={`rounded-lg border-2 p-3 text-xs flex items-center justify-between transition-colors ${
                        theme === 'dark'
                          ? 'border-cp-crimson bg-cp-crimson/5 font-semibold text-cp-text'
                          : 'border-cp-border bg-cp-card text-cp-text-secondary hover:border-cp-text-secondary/50 hover:bg-cp-secondary hover:text-cp-text'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span className="h-3.5 w-3.5 rounded-full border border-zinc-600 bg-[#090A0D]" />
                        <span>Obsidian Crimson (Dark)</span>
                      </span>
                      {theme === 'dark' && <span className="h-2 w-2 rounded-full bg-cp-crimson" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => setTheme('light')}
                      aria-pressed={theme === 'light'}
                      className={`rounded-lg border-2 p-3 text-xs flex items-center justify-between transition-colors ${
                        theme === 'light'
                          ? 'border-cp-crimson bg-cp-crimson/5 font-semibold text-cp-text'
                          : 'border-cp-border bg-cp-card text-cp-text-secondary hover:border-cp-text-secondary/50 hover:bg-cp-secondary hover:text-cp-text'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span className="h-3.5 w-3.5 rounded-full border border-gray-300 bg-white" />
                        <span>Light Theme (Enterprise)</span>
                      </span>
                      {theme === 'light' && <span className="h-2 w-2 rounded-full bg-cp-crimson" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                    Time Format
                  </label>
                  <select
                    value={timeFormat}
                    onChange={(e) => setTimeFormat(e.target.value)}
                    className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text"
                  >
                    <option value="24h">24-hour (14:30:00 UTC)</option>
                    <option value="12h">12-hour (02:30:00 PM UTC)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                    Date Format
                  </label>
                  <select
                    value={dateFormat}
                    onChange={(e) => setDateFormat(e.target.value)}
                    className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text"
                  >
                    <option value="YYYY-MM-DD">YYYY-MM-DD (2026-11-06)</option>
                    <option value="MMM D, YYYY">MMM D, YYYY (Nov 6, 2026)</option>
                    <option value="DD/MM/YYYY">DD/MM/YYYY (06/11/2026)</option>
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => handleSave('Appearance')}
                  disabled={!canManageOrg || savingSection === 'Appearance'}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-4 py-2 text-xs font-semibold text-white hover:bg-cp-red transition-colors disabled:opacity-50"
                >
                  <Save className="h-4 w-4" /> {savingSection === 'Appearance' ? 'Saving...' : 'Save Appearance'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Invite Member Modal */}
      <Modal
        open={inviteModalOpen}
        onClose={() => setInviteModalOpen(false)}
        title="Invite Engineering Colleague"
      >
        <form onSubmit={handleInvite} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-cp-text-secondary mb-1">
              Email Address
            </label>
            <input
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="teammate@company.com"
              className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-cp-text-secondary mb-1">Role</label>
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as 'admin' | 'developer' | 'viewer')}
              className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson"
            >
              <option value="admin">Admin (Full cluster management)</option>
              <option value="developer">Developer (Incidents & telemetry read/write)</option>
              <option value="viewer">Viewer (Read-only observation)</option>
            </select>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setInviteModalOpen(false)}
              className="rounded-lg border border-cp-border bg-cp-elevated px-4 py-2 text-xs font-semibold text-cp-text"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={inviting}
              className="rounded-lg bg-cp-crimson px-4 py-2 text-xs font-semibold text-white hover:bg-cp-red disabled:opacity-50"
            >
              {inviting ? 'Sending...' : 'Send Invite'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
export default SettingsPage

