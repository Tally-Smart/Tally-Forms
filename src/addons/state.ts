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
  /** Shown as an Employee portal tile (first in the row) instead of a top tab, e.g. Tasks since v0.1.121. */
  inPortal?: boolean;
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

/** Every add-on entry (top tab or portal tile) this user gets: installed, switched on, and meant for them. */
export function addonEntriesFor(u: SessionUser): AddonTab[] {
  if (u.isTechnician) return [];
  return [...tabs.values()].filter((t) => isAddonEnabled(t.id) && t.forUser(u));
}

/** Top tabs to show this user (add-ons that live in the Employee portal are left out). */
export function addonTabsFor(u: SessionUser): AddonTab[] {
  return addonEntriesFor(u).filter((t) => !t.inPortal);
}

/** Employee portal tiles to show this user, drawn first in the portal's tile row. */
export function addonTilesFor(u: SessionUser): AddonTab[] {
  return addonEntriesFor(u).filter((t) => t.inPortal);
}

/** True when this add-on id is shown in the Employee portal, so its pages light up the Employee portal tab. */
export function isPortalAddon(id: string): boolean {
  return tabs.get(id)?.inPortal === true;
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
