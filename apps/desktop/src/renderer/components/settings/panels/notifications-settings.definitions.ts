import { alwaysAvailable, isDesktopRowAvailable } from '@/lib/settings/settings-availability'
import { defineSettingsSection } from '@/lib/settings-search/settings-definitions'

/**
 * Settings ▸ Notifications: which heal changes raise an operating-system notification, and
 * when. The tab strip's own marks (Needs you, the unread dots) are not set here: they always
 * show.
 */
export const NOTIFICATIONS = defineSettingsSection('notifications', {
  page: {
    availableWhen: alwaysAvailable,
    label: 'Notifications',
    description: 'Which heal changes notify you through the operating system, and when.',
    keywords: ['alerts', 'notify', 'banner', 'toast', 'system notifications', 'os notifications'],
  },
  events: {
    kind: 'group',
    search: { anchor: 'notifications-events' },
    label: 'Notify me when',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['events', 'kinds', 'heal'],
  },
  review: {
    kind: 'row',
    group: 'events',
    search: { anchor: 'notifications-review' },
    label: 'A pull request needs review',
    description: 'A heal has opened its pull request and is waiting for you to look at it.',
    availableWhen: alwaysAvailable,
    keywords: ['needs you', 'approval', 'waiting', 'manual review', 'pr'],
  },
  failed: {
    kind: 'row',
    group: 'events',
    search: { anchor: 'notifications-failed' },
    label: 'A heal fails',
    description: 'A heal ended without a fix, or was aborted.',
    availableWhen: alwaysAvailable,
    keywords: ['failure', 'error', 'aborted', 'gave up'],
  },
  merged: {
    kind: 'row',
    group: 'events',
    search: { anchor: 'notifications-merged' },
    label: 'A pull request is merged',
    description: 'The pull request for a heal was merged, and the heal is done.',
    availableWhen: alwaysAvailable,
    keywords: ['done', 'succeeded', 'finished', 'merge', 'pr'],
  },
  delivery: {
    kind: 'group',
    search: { anchor: 'notifications-delivery' },
    label: 'Delivery',
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ['when', 'focus'],
  },
  onlyInBackground: {
    kind: 'row',
    group: 'delivery',
    search: { anchor: 'notifications-only-in-background' },
    label: 'Notify only while Adamant is in the background',
    description:
      'On: a notification appears only while this window is not in front. Off: it also appears while you are using the app.',
    availableWhen: alwaysAvailable,
    keywords: ['background', 'foreground', 'focused', 'in front', 'away'],
  },
  // The two rows below act through main, so they are not drawn (or found) without it.
  test: {
    kind: 'row',
    group: 'delivery',
    search: { anchor: 'notifications-test' },
    label: 'Test notification',
    description:
      'Sends one notification now, whatever the switches say. Clicking it brings this window forward.',
    availableWhen: isDesktopRowAvailable,
    keywords: ['test', 'try', 'send', 'check'],
  },
  system: {
    kind: 'row',
    group: 'delivery',
    search: { anchor: 'notifications-system-settings' },
    label: 'System notification settings',
    description:
      'Banners, sounds and Do Not Disturb are decided by your operating system, per app.',
    availableWhen: isDesktopRowAvailable,
    keywords: ['banners', 'sounds', 'do not disturb', 'focus mode', 'permission', 'allow'],
  },
})
