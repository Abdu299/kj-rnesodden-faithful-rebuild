// Group definitions are shared by dishes with the same extras. A size can add its own group.
export function optionGroupsFor(restaurant, item, variant) {
  const ids = [...(item.groupIds ?? []), ...(variant.groupIds ?? [])];
  const groups = ids.map((id) => restaurant.optionGroups[id]);
  if (item.options.length) {
    groups.push({ id: "extras", label: "Tilvalg", min: 0, max: item.options.length, options: item.options });
  }
  return groups;
}

// Both the cart and the order service resolve prices and required choices here.
export function selectedOptions(groups, ids) {
  if (!Array.isArray(ids) || new Set(ids).size !== ids.length) return null;
  const selected = new Set(ids);
  const options = [];
  for (const group of groups) {
    const matches = group.options.filter((option) => selected.has(option.id));
    if (matches.length < group.min || matches.length > group.max) return null;
    options.push(...matches);
  }
  return options.length === ids.length ? options : null;
}
