import { NavLink } from 'react-router-dom'
import {
  Home,
  Bell,
  Radar,
  Zap,
  Building2,
  MessageSquare,
  Shield,
  Box,
  ClipboardList,
  GraduationCap,
} from 'lucide-react'
import { cn } from '../primitives/cn'

type Item = { to: string; label: string; Icon: typeof Home; enabled: boolean }

const ITEMS: Item[] = [
  { to: '/',          label: 'Home',      Icon: Home,          enabled: true  },
  { to: '/alerts',    label: 'Alerts',    Icon: Bell,          enabled: true  },
  { to: '/soc',       label: 'SOC',       Icon: Radar,         enabled: true  },
  { to: '/ir/templates', label: 'IR',     Icon: ClipboardList, enabled: true  },
  { to: '/training/modules', label: 'Training', Icon: GraduationCap, enabled: true },
  { to: '/actions',   label: 'Actions',   Icon: Zap,           enabled: true  },
  { to: '/customers', label: 'Customers', Icon: Building2,     enabled: true  },
  { to: '/bot',       label: 'Bot',       Icon: MessageSquare, enabled: true  },
  { to: '/security',  label: 'Security',  Icon: Shield,        enabled: true  },
  { to: '/software',  label: 'Software',  Icon: Box,           enabled: true  },
]

export function Sidebar() {
  return (
    <aside className="w-20 flex-shrink-0 border-r border-white/5 bg-black/40 backdrop-blur-sm flex flex-col items-stretch py-3">
      <nav className="flex flex-col gap-1 px-2">
        {ITEMS.map(({ to, label, Icon, enabled }) =>
          enabled ? (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              title={label}
              className={({ isActive }) =>
                cn(
                  'group flex flex-col items-center justify-center gap-1 py-2 rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50',
                  isActive
                    ? 'bg-white/[0.07] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                    : 'text-slate-500 hover:text-slate-200',
                )
              }
            >
              <Icon size={16} />
              <span className="text-[9px] uppercase tracking-wider">{label}</span>
            </NavLink>
          ) : (
            <div
              key={to}
              className="flex flex-col items-center justify-center gap-1 py-2 rounded-md text-slate-700 opacity-50 cursor-not-allowed"
              title="Coming soon"
            >
              <Icon size={16} />
              <span className="text-[9px] uppercase tracking-wider">{label}</span>
            </div>
          ),
        )}
      </nav>
    </aside>
  )
}
