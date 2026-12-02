import type {
  FilterDimension,
  FilterOptionGroup,
} from "../../domain/catalog/facets.ts";
import type { SidebarScope } from "../../domain/catalog/model.ts";

export interface FilterPanelEditor {
  highlighted(key: string): boolean;
  start(event: DragEvent, id: string): void;
  finish(): void;
  over(event: DragEvent, key: string): void;
  leave(event: DragEvent, key: string): void;
  drop(
    event: DragEvent,
    scope: SidebarScope,
    name?: string,
  ): FilterDimension | undefined;
  dropOnTab(
    event: DragEvent,
    dimension: FilterDimension,
  ): FilterDimension | undefined;
  editTag(id: string): void;
  deleteGroup(group: FilterOptionGroup): void;
}
