// File tags: package type, architecture, release channel, devices.
//
// The edit page offers these per file as "tag groups" of the product's
// category (GET /p/<id>/gettaggroupsforcatajax). The group ids differ per
// category, the tag ids don't, so inputs are resolved to tag ids here and to
// groups at run time from the live list.

/** Tag ids seen in the opendesktop "Add Product" form (December 2026). */
export const KNOWN_TAGS = {
  'package-type': {
    appimage: 381,
    debian: 614, deb: 614, ubuntu: 614,
    opensuse: 615, suse: 615, 'opensuse-rpm': 615,
    redhat: 616, rpm: 616, fedora: 616, 'redhat-rpm': 616,
    arch: 617, archlinux: 617, pacman: 617, 'arch-tar-gz': 617,
    flatpak: 618,
    snap: 619, snappy: 619,
    source: 696, 'source-code': 696, sources: 696,
  },
  architecture: {
    x86_64: 691, amd64: 691, x64: 691, 'x86-64': 691,
    arm64: 693, aarch64: 693,
  },
  'release-channel': {
    stable: 4562, release: 4562,
    git: 4563, nightly: 4563,
    beta: 14305,
  },
  devices: {
    desktop: 508,
  },
};

export const TAG_INPUTS = Object.keys(KNOWN_TAGS);

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9_]+/g, '-').replace(/^-+|-+$/g, '');

/** Splits "a, b\nc" into ["a","b","c"]. */
export function splitList(value) {
  if (value == null) return [];
  return String(value).split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * First pass, offline: numbers stay numbers, known names become ids, unknown
 * names are kept for matching against the live tag list.
 * Returns [{ input, wanted: 'AppImage', id: 381 | null }].
 */
export function preResolve(kind, value) {
  const table = KNOWN_TAGS[kind];
  return splitList(value).map((wanted) => {
    if (/^\d+$/.test(wanted)) return { input: kind, wanted, id: Number(wanted) };
    const id = table[norm(wanted)] ?? table[norm(wanted).replace(/-/g, '')] ?? null;
    return { input: kind, wanted, id };
  });
}

/** Normalizes the tag group list from gettaggroupsforcatajax. */
export function normalizeGroups(response) {
  let groups = response?.tag_groups ?? response;
  if (groups && !Array.isArray(groups) && typeof groups === 'object') groups = Object.values(groups);
  if (!Array.isArray(groups)) return [];
  return groups.map((g) => {
    let list = g.tag_list ?? {};
    // tag_list is {tag_id: name}; accept an array of {tag_id, tag_name} too.
    if (Array.isArray(list)) list = Object.fromEntries(list.map((t) => [String(t.tag_id ?? t.id), t.tag_fullname ?? t.tag_name ?? t.name ?? '']));
    const selected = (g.selected_tags ?? []).map((t) => String(t.tag_id ?? t));
    return {
      id: String(g.tag_group_id ?? g.group_id),
      name: g.group_display_name || g.group_name || g.group_legacy_name || '',
      legacyName: g.group_legacy_name || '',
      multi: String(g.is_multi_select) === '1',
      tags: Object.entries(list).map(([id, name]) => ({ id: String(id), name: String(name) })),
      selected,
    };
  });
}

/**
 * Second pass, with the live groups: finds each wanted tag's group. Returns
 * [{ groupId, groupName, multi, tagIds: [...] }], one entry per group, or
 * throws with a message that lists what the category offers.
 */
export function resolveTags(wantedByKind, groups) {
  const byGroup = new Map();
  for (const [kind, wanted] of Object.entries(wantedByKind)) {
    for (const w of wanted) {
      let hit = null;
      for (const g of groups) {
        const t = w.id != null
          ? g.tags.find((x) => x.id === String(w.id))
          : g.tags.find((x) => norm(x.name) === norm(w.wanted)) ?? g.tags.find((x) => norm(x.name).replace(/-/g, '') === norm(w.wanted).replace(/-/g, ''));
        if (t) { hit = { g, t }; break; }
      }
      if (!hit) {
        const offered = groups.map((g) => `${g.name || g.legacyName}: ${g.tags.map((t) => `${t.name} (${t.id})`).join(', ')}`).join('; ');
        throw new Error(`${kind} "${w.wanted}" is not offered for this product's category. Offered: ${offered || 'no file tags at all'}`);
      }
      const entry = byGroup.get(hit.g.id) ?? { groupId: hit.g.id, groupName: hit.g.name || hit.g.legacyName, multi: hit.g.multi, kinds: new Set(), tagIds: [], tagNames: [] };
      entry.kinds.add(kind);
      if (!entry.tagIds.includes(hit.t.id)) { entry.tagIds.push(hit.t.id); entry.tagNames.push(hit.t.name); }
      byGroup.set(hit.g.id, entry);
    }
  }
  const out = [];
  for (const e of byGroup.values()) {
    if (!e.multi && e.tagIds.length > 1) {
      throw new Error(`${e.groupName} takes one value, got ${e.tagIds.length} (${e.tagIds.join(', ')})`);
    }
    out.push({ groupId: e.groupId, groupName: e.groupName, multi: e.multi, kinds: [...e.kinds], tagIds: e.tagIds, tagNames: e.tagNames });
  }
  return out;
}
