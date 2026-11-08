import { type SVGProps } from 'react'

// Placeholder owned by Yuvansh (UI component library). Every icon is the same
// plain circle so the app runs; his commit replaces this file with real icons.
// Keep these names and props: pages import them.

export interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number | string
}

function Placeholder({ size = 16, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
      {...props}
    >
      <circle cx="12" cy="12" r="8" />
    </svg>
  )
}

export function SidebarIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function GitHubIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function GoogleIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function GitPullRequestIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function GitBranchIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function GitCommitIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function ShieldCheckIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function CheckCircleIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function AlertCircleIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function ClockIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function TerminalIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function PlayIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function RotateCcwIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function BoxIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function LayoutDashboardIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function ExternalLinkIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function LogOutIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function ChevronRightIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function SearchIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function ActivityIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function SparklesIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function CopyIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function CheckIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function SettingsIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function ChevronDownIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function FileCodeIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function XIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function XCircleIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function CircleDashedIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function LoaderIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function HistoryIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function InboxIcon(props: IconProps) {
  return <Placeholder {...props} />
}

export function KeyIcon(props: IconProps) {
  return <Placeholder {...props} />
}
