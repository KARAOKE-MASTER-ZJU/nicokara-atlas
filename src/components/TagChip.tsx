import { X } from 'lucide-react';
import type { Tag } from '../types';
export function TagChip({ tag, selected, count, onClick, removable = false }: { tag: Tag; selected?: boolean; count?: number; onClick?: () => void; removable?: boolean }) {
  return <button type="button" className={`tag ${selected ? 'selected' : ''}`} onClick={onClick}><span>{tag.name}</span>{count !== undefined && <small>{count}</small>}{removable && <X size={12} />}</button>;
}
