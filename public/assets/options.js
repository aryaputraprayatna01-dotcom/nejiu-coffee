// Option rules shared by the shop page and the server, so both always agree on what is allowed and what it costs.
// Group: { id, name, min, max, dependsOn: choice id or null, choices: [{ id, name, price, isDefault }] }

export const visibleGroups = (groups, ids) => groups.filter((group) => !group.dependsOn || ids.includes(group.dependsOn));

// Choices for a request that names none. A required group without a default falls back to its first choices.
export function defaultIds(groups) {
  const take = (group) => {
    const marked = group.choices.filter((choice) => choice.isDefault).slice(0, group.max);
    const rest = group.choices.filter((choice) => !marked.includes(choice)).slice(0, Math.max(0, group.min - marked.length));
    return [...marked, ...rest].map((choice) => choice.id);
  };
  const base = groups.filter((group) => !group.dependsOn).flatMap(take);
  return [...base, ...groups.filter((group) => base.includes(group.dependsOn)).flatMap(take)];
}

// Returns { picked, extra } or { error, groupId }.
export function resolveOptions(groups, ids) {
  const picked = [];
  for (const group of visibleGroups(groups, ids)) {
    const chosen = group.choices.filter((choice) => ids.includes(choice.id));
    if (chosen.length < group.min) return { error: group.min > 1 ? `Pilih ${group.min} untuk ${group.name}` : `Pilih ${group.name} dulu`, groupId: group.id };
    if (chosen.length > group.max) return { error: `${group.name} maksimal ${group.max}`, groupId: group.id };
    picked.push(...chosen.map((choice) => ({ group: group.name, name: choice.name, price: choice.price })));
  }
  if (picked.length !== ids.length) return { error: 'Ada pilihan yang sudah tidak tersedia. Pilih ulang.' };
  return { picked, extra: picked.reduce((sum, choice) => sum + choice.price, 0) };
}
