import type { SessionUser } from '../auth.js';

// What the core needs to know about add-ons while drawing a page: which tabs to show and which scripts to load.
// The registry fills this in at start-up. This file imports nothing from any add-on, so the core never depends on one.

export interface AddonTab {
  /** The add-on's id, also the tab's "active" id. */
  id: string;
  href: string;
  label: string;
  /** Inner SVG of a 24px outline icon (drawn with currentColor). */
  icon: string;
  /** Scripts loaded on every backend page for people who see the tab (e.g. a count badge on the tab). */
  scripts: string[];
  /** Who sees the tab. Technicians never do. */
  forUser: (u: SessionUser) => boolean;
}

const tabs = new Map<string, AddonTab>();
const enabled = new Map<string, boolean>();

export function setAddonTab(tab: AddonTab): void {
  tabs.set(tab.id, tab);
}

export function setAddonEnabled(id: string, on: boolean): void {
  enabled.set(id, on);
}

/** Installed and switched on. */
export function isAddonEnabled(id: string): boolean {
  return enabled.get(id) === true;
}

/** Tabs to show this user: installed, switched on, and meant for them. */
export function addonTabsFor(u: SessionUser): AddonTab[] {
  if (u.isTechnician) return [];
  return [...tabs.values()].filter((t) => isAddonEnabled(t.id) && t.forUser(u));
}

/**
 * An add-on's own part of the Notifications page (/admin/notifications), for example which task events to be
 * told about. Shown only while the add-on is switched on, and never to technicians.
 */
export type NotificationSection = (u: SessionUser) => Promise<string>;
const sections = new Map<string, NotificationSection>();

export function setNotificationSection(id: string, render: NotificationSection): void {
  sections.set(id, render);
}

export async function notificationSectionsFor(u: SessionUser): Promise<string[]> {
  if (u.isTechnician) return [];
  return Promise.all([...sections.entries()].filter(([id]) => isAddonEnabled(id)).map(([, f]) => f(u)));
}
