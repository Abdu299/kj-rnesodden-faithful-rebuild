export type MenuOption = { id: string; label: string; price: number };
export type MenuOptionGroup = {
  id: string;
  label: string;
  min: number;
  max: number;
  options: MenuOption[];
};
export function optionGroupsFor(
  restaurant: { optionGroups?: Record<string, MenuOptionGroup> },
  item: { groupIds?: string[]; options: MenuOption[] },
  variant: { id: string; groupIds?: string[] },
): MenuOptionGroup[];
export function selectedOptions(groups: MenuOptionGroup[], ids: string[]): MenuOption[] | null;
