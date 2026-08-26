import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { CategoryNode } from '@inventory/shared';
import { ApiError } from '@/lib/api-client';
import { Badge, Button, Drawer, EmptyState, Input, Select } from '@/components/ui/primitives';
import {
  flattenCategories,
  useArchiveCategory,
  useCategories,
  useCreateCategory,
  useUpdateCategory,
} from './api';

/**
 * The category tree.
 *
 * Categories are a real tree with materialised paths, so moving one takes its
 * whole subtree with it. Archiving is refused while a category still holds
 * products or live children — the server enforces that, and the error is shown
 * verbatim rather than being second-guessed here.
 */
export function CategoryManager({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [includeArchived, setIncludeArchived] = useState(false);
  const { data: tree, isLoading } = useCategories(includeArchived);

  const create = useCreateCategory();
  const update = useUpdateCategory();
  const archive = useArchiveCategory();

  const [newName, setNewName] = useState('');
  const [newParentId, setNewParentId] = useState<number | ''>('');
  const [error, setError] = useState<string | null>(null);

  const options = useMemo(() => flattenCategories(tree ?? []), [tree]);

  async function run(action: () => Promise<unknown>, success: string) {
    setError(null);
    try {
      await action();
      toast.success(success);
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'That did not work';
      setError(message);
      toast.error(message);
    }
  }

  async function addCategory() {
    if (newName.trim() === '') {
      setError('A category needs a name');
      return;
    }
    await run(async () => {
      await create.mutateAsync({
        name: newName.trim(),
        parentId: newParentId === '' ? null : newParentId,
        sortOrder: 0,
      });
      setNewName('');
    }, `${newName.trim()} added`);
  }

  /** Renders the tree depth-first, indenting by depth. */
  function renderNodes(nodes: CategoryNode[], depth = 0): React.ReactNode {
    return nodes.map((node) => (
      <div key={node.id}>
        <div
          className={`flex items-center justify-between gap-3 border-b border-border py-2 ${
            node.isArchived ? 'opacity-50' : ''
          }`}
          style={{ paddingLeft: `${depth * 20}px` }}
        >
          <div className="flex min-w-0 items-center gap-2">
            {depth > 0 && <span className="text-muted-foreground">└</span>}
            <span className="truncate text-sm">{node.name}</span>
            <span className="font-mono text-xs text-muted-foreground">{node.slug}</span>
            {node.isArchived && <Badge tone="warning">Archived</Badge>}
          </div>

          <div className="flex shrink-0 gap-1">
            <Button
              variant="ghost"
              onClick={() => {
                const name = window.prompt('Rename this category', node.name);
                if (!name || name === node.name) return;
                void run(
                  () => update.mutateAsync({ id: node.id, body: { name } }),
                  'Category renamed',
                );
              }}
            >
              Rename
            </Button>

            <Button
              variant="ghost"
              onClick={() => {
                const answer = window.prompt(
                  `Move "${node.name}" under which category id? Leave blank for top level.\n\n` +
                    options
                      .filter((o) => o.id !== node.id)
                      .map((o) => `${o.id}: ${o.label.trim()}`)
                      .join('\n'),
                );
                if (answer === null) return;
                const parentId = answer.trim() === '' ? null : Number(answer.trim());
                if (parentId !== null && Number.isNaN(parentId)) return;
                void run(
                  () => update.mutateAsync({ id: node.id, body: { parentId } }),
                  'Category moved with its subtree',
                );
              }}
            >
              Move
            </Button>

            <Button
              variant="ghost"
              onClick={() =>
                void run(
                  () => archive.mutateAsync({ id: node.id, archived: !node.isArchived }),
                  node.isArchived ? 'Category restored' : 'Category archived',
                )
              }
            >
              {node.isArchived ? 'Restore' : 'Archive'}
            </Button>
          </div>
        </div>

        {node.children.length > 0 && renderNodes(node.children, depth + 1)}
      </div>
    ));
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Categories"
      subtitle="A tree. Moving a category takes everything beneath it."
    >
      <div className="space-y-5">
        <section className="space-y-3 rounded-[var(--radius)] border border-border p-4">
          <h3 className="text-sm font-medium">Add a category</h3>

          <div className="flex flex-wrap gap-2">
            <Input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void addCategory();
              }}
              placeholder="Footwear"
              className="min-w-40 flex-1"
            />

            <Select
              value={newParentId}
              onChange={(event) =>
                setNewParentId(event.target.value ? Number(event.target.value) : '')
              }
            >
              <option value="">Top level</option>
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  under {option.label.trim()}
                </option>
              ))}
            </Select>

            <Button variant="primary" disabled={create.isPending} onClick={() => void addCategory()}>
              Add
            </Button>
          </div>

          <p className="text-xs text-muted-foreground">
            The URL slug is derived from the name. Two categories cannot share a slug under the
            same parent.
          </p>
        </section>

        {error && <p className="text-sm text-destructive">{error}</p>}

        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(event) => setIncludeArchived(event.target.checked)}
          />
          Show archived
        </label>

        <div className="rounded-[var(--radius)] border border-border px-3">
          {isLoading && <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>}
          {!isLoading && (tree?.length ?? 0) === 0 && (
            <EmptyState title="No categories yet" hint="Add one above to start organising." />
          )}
          {tree && renderNodes(tree)}
        </div>
      </div>
    </Drawer>
  );
}
