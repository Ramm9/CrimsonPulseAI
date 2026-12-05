import { create } from 'zustand'
import type { EnvironmentType, Notification, Project } from '@/types'
import { generateId } from '@/utils/helpers'

export type TimeRange = '1h' | '6h' | '24h' | '7d' | '30d'

export type ThemeMode = 'dark' | 'light'

export type ToastType = 'success' | 'error' | 'warning' | 'info'

const VALID_TIME_RANGES: TimeRange[] = ['1h', '6h', '24h', '7d', '30d']
const VALID_ENVS: EnvironmentType[] = ['development', 'staging', 'production']

function readStoredProject(): { projectId: string | null; initialized: boolean } {
  if (typeof localStorage === 'undefined') return { projectId: null, initialized: false }
  try {
    const val = localStorage.getItem('cp_selected_project')
    if (val === null) return { projectId: null, initialized: false }
    if (val === '__all__') return { projectId: null, initialized: true }
    return { projectId: val || null, initialized: Boolean(val) }
  } catch {
    return { projectId: null, initialized: false }
  }
}

function readStoredEnvironment(): EnvironmentType {
  if (typeof localStorage === 'undefined') return 'production'
  try {
    const val = localStorage.getItem('cp_selected_environment') as EnvironmentType | null
    return val && VALID_ENVS.includes(val) ? val : 'production'
  } catch {
    return 'production'
  }
}

function readStoredTimeRange(): TimeRange {
  if (typeof localStorage === 'undefined') return '24h'
  try {
    const val = localStorage.getItem('cp_time_range') as TimeRange | null
    return val && VALID_TIME_RANGES.includes(val) ? val : '24h'
  } catch {
    return '24h'
  }
}

function writeStorageSafe(key: string, value: string): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(key, value)
  } catch {
    // ignore storage errors
  }
}

export function getInitialTheme(): ThemeMode {
  if (typeof localStorage === 'undefined') return 'dark'
  try {
    return localStorage.getItem('cp_theme') === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

export function applyThemeToDocument(theme: ThemeMode, persist = true): void {
  if (typeof document !== 'undefined') {
    const root = document.documentElement
    if (theme === 'light') {
      root.classList.add('light')
      root.setAttribute('data-theme', 'light')
      root.style.colorScheme = 'light'
    } else {
      root.classList.remove('light')
      root.setAttribute('data-theme', 'dark')
      root.style.colorScheme = 'dark'
    }
  }
  if (persist && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem('cp_theme', theme)
    } catch {
      // ignore storage failure
    }
  }
}

export interface Toast {
  id: string
  type: ToastType
  title: string
  message: string
}

interface AppState {
  // Sidebar
  sidebarCollapsed: boolean
  toggleSidebar: () => void

  // Backend Connection & Offline / Demo Mode
  backendConnected: boolean | null
  setBackendConnected: (connected: boolean) => void
  isDemoMode: boolean
  setDemoMode: (isDemo: boolean) => void

  // Projects
  projects: Project[]
  setProjects: (projects: Project[]) => void
  currentProject: string | null
  setCurrentProject: (id: string | null) => void
  selectProject: (id: string | null, env?: EnvironmentType) => void
  projectScopeInitialized: boolean
  setProjectScopeInitialized: (initialized: boolean) => void

  // Environment
  currentEnvironment: EnvironmentType
  setEnvironment: (env: EnvironmentType) => void

  // Time range
  timeRange: TimeRange
  setTimeRange: (range: TimeRange) => void

  // Notifications
  notifications: Notification[]
  setNotifications: (notifications: Notification[]) => void
  markNotificationRead: (id: string) => void
  markAllRead: () => void

  // Toasts
  toasts: Toast[]
  addToast: (toast: Omit<Toast, 'id'> & { id?: string }) => void
  removeToast: (id: string) => void

  // Command palette
  commandPaletteOpen: boolean
  setCommandPaletteOpen: (open: boolean) => void

  // Search
  searchQuery: string
  setSearchQuery: (q: string) => void

  // Theme
  theme: ThemeMode
  setTheme: (theme: ThemeMode) => void
}

const initialProjectState = readStoredProject()

export const useAppStore = create<AppState>((set) => ({
  // Sidebar
  sidebarCollapsed: false,
  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),

  // Backend Connection & Offline / Demo Mode
  backendConnected: false,
  setBackendConnected: (connected) => set({ backendConnected: connected, isDemoMode: !connected }),
  isDemoMode: true,
  setDemoMode: (isDemo) => set({ isDemoMode: isDemo }),

  // Projects
  projects: [],
  setProjects: (projects) => set({ projects }),
  currentProject: initialProjectState.projectId,
  setCurrentProject: (id) => {
    writeStorageSafe('cp_selected_project', id ? id : '__all__')
    set({ currentProject: id })
  },
  selectProject: (id, env) => {
    writeStorageSafe('cp_selected_project', id ? id : '__all__')
    set((state) => {
      const nextEnv = env ?? state.currentEnvironment
      writeStorageSafe('cp_selected_environment', nextEnv)
      return {
        currentProject: id,
        currentEnvironment: nextEnv,
        projectScopeInitialized: true,
      }
    })
  },
  projectScopeInitialized: initialProjectState.initialized,
  setProjectScopeInitialized: (initialized) => set({ projectScopeInitialized: initialized }),

  // Environment
  currentEnvironment: readStoredEnvironment(),
  setEnvironment: (env) => {
    writeStorageSafe('cp_selected_environment', env)
    set({ currentEnvironment: env })
  },

  // Time range
  timeRange: readStoredTimeRange(),
  setTimeRange: (range) => {
    writeStorageSafe('cp_time_range', range)
    set({ timeRange: range })
  },

  // Notifications — populated dynamically from active Neon incidents & anomalies
  notifications: [],
  setNotifications: (notifications) => set({ notifications }),
  markNotificationRead: (id) =>
    set((state) => ({
      notifications: state.notifications.map((n) =>
        n.id === id ? { ...n, read: true } : n
      ),
    })),
  markAllRead: () =>
    set((state) => ({
      notifications: state.notifications.map((n) => ({ ...n, read: true })),
    })),

  // Toasts
  toasts: [],
  addToast: (toast) =>
    set((state) => ({
      toasts: [...state.toasts, { id: toast.id || generateId(), ...toast }],
    })),
  removeToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),

  // Command palette
  commandPaletteOpen: false,
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),

  // Search
  searchQuery: '',
  setSearchQuery: (q) => set({ searchQuery: q }),

  // Theme
  theme: getInitialTheme(),
  setTheme: (theme) => {
    applyThemeToDocument(theme)
    set({ theme })
  },
}))
