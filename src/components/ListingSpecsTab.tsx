import React, { useEffect, useState } from 'react';
import { AlertCircle, FileText, Loader2, Palette, Ruler, Tag, Trash2 } from 'lucide-react';
import { ListingEdits, Product } from '../types';

// Product Specs & Colors: the store listing copy research wrote, which Deliver to
// WordPress sends as `generated_content`. Short description, tags and sizes are
// editable; the long description is shown as the store will render it; the
// colours are read-only, being the numbered cells of the generated Colors image.

interface ListingSpecsTabProps {
  product: Product;
  /** True while a job runs - it may be rewriting this very copy. */
  isLocked: boolean;
  onApplyProduct: (product: Product) => void;
}

/** The tags the long description may use. Anything else is unwrapped to its text. */
const ALLOWED_TAGS = new Set(['P', 'UL', 'OL', 'LI', 'STRONG', 'B', 'EM', 'BR']);

/** Rebuilds model-written HTML from allowed tags only, with no attributes. */
function sanitizeHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const clean = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      const div = document.createElement('div');
      div.textContent = node.textContent ?? '';
      return div.innerHTML;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = node as Element;
    if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') return '';
    const inner = Array.from(el.childNodes).map(clean).join('');
    if (!ALLOWED_TAGS.has(el.tagName)) return inner;
    const tag = el.tagName.toLowerCase();
    return tag === 'br' ? '<br>' : `<${tag}>${inner}</${tag}>`;
  };
  return Array.from(doc.body.childNodes).map(clean).join('');
}

export const ListingSpecsTab: React.FC<ListingSpecsTabProps> = ({
  product,
  isLocked,
  onApplyProduct,
}) => {
  const research = product.research;
  const [shortDraft, setShortDraft] = useState(research?.shortDescriptionHe ?? '');
  const [newTag, setNewTag] = useState('');
  const [newSize, setNewSize] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A research run or another save replaces the stored text; follow it.
  useEffect(() => {
    setShortDraft(research?.shortDescriptionHe ?? '');
  }, [research?.shortDescriptionHe]);

  const hasListing = Boolean(
    research?.shortDescriptionHe?.trim() && research?.longDescriptionHe?.trim()
  );

  if (!hasListing) {
    return (
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-2xs">
        <div className="flex items-start gap-3 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-4">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">No descriptions yet</p>
            <p className="text-xs mt-1">
              Run research again to write the short description, long description, tags
              and sizes. Deliver to WordPress is blocked until then.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const tags = research?.tagsHe ?? [];
  const sizes = research?.sizeOptions ?? [];
  const colors = research?.colorVariants ?? [];

  const save = async (edits: ListingEdits) => {
    if (isLocked || isSaving) return;
    setIsSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/products/${product.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(edits),
      });
      const data = await res.json();
      if (data.success && data.product) onApplyProduct(data.product);
      else setError(data.error || 'Could not save the change.');
    } catch (e) {
      console.error('Failed to save listing edits', e);
      setError('Could not reach the server.');
    } finally {
      setIsSaving(false);
    }
  };

  const saveShort = () => {
    if (shortDraft.trim() && shortDraft.trim() !== research?.shortDescriptionHe) {
      save({ shortDescriptionHe: shortDraft });
    } else {
      setShortDraft(research?.shortDescriptionHe ?? '');
    }
  };

  const addTo = (list: string[], value: string, key: 'tagsHe' | 'sizeOptions') => {
    const item = value.trim();
    if (!item || list.includes(item)) return false;
    save({ [key]: [...list, item] });
    return true;
  };

  const inputClass =
    'px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900 disabled:opacity-50';
  const buttonClass =
    'px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-xl hover:bg-slate-800 disabled:opacity-50';

  const chipList = (items: string[], key: 'tagsHe' | 'sizeOptions') => (
    <div className="flex flex-wrap gap-2" dir="rtl">
      {items.length === 0 && <span className="text-xs text-slate-400">None</span>}
      {items.map((item) => (
        <span
          key={item}
          className="inline-flex items-center gap-1.5 px-3 py-1 bg-white border border-slate-200 rounded-xl text-xs font-medium text-slate-800"
        >
          {item}
          <button
            onClick={() => save({ [key]: items.filter((i) => i !== item) })}
            disabled={isLocked || isSaving}
            className="text-slate-400 hover:text-red-500 disabled:opacity-50"
            title="Remove"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </span>
      ))}
    </div>
  );

  return (
    <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-2xs space-y-6">
      <div className="border-b border-slate-200 pb-4 flex items-center justify-between gap-4">
        <div>
          <h3 className="text-base font-bold text-slate-900">Product Specs & Colors</h3>
          <p className="text-xs text-slate-500">
            Written by research and sent to WordPress as is. Running research again
            replaces any edits made here.
          </p>
        </div>
        {isSaving && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
      </div>

      {isLocked && (
        <p className="text-xs text-amber-700">A job is running for this product - editing is paused.</p>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}

      {/* Short description */}
      <div className="space-y-1">
        <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-2">
          <FileText className="w-4 h-4 text-teal-600" />
          Short Description
        </label>
        <textarea
          rows={2}
          dir="rtl"
          value={shortDraft}
          disabled={isLocked}
          onChange={(e) => setShortDraft(e.target.value)}
          onBlur={saveShort}
          className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-teal-500 disabled:opacity-50"
        />
      </div>

      {/* Long description - preview only */}
      <div className="space-y-1">
        <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-2">
          <FileText className="w-4 h-4 text-teal-600" />
          Long Description
        </label>
        <div
          dir="rtl"
          className="p-4 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-800 space-y-2 [&_ul]:list-disc [&_ul]:pr-5 [&_ol]:list-decimal [&_ol]:pr-5"
          dangerouslySetInnerHTML={{ __html: sanitizeHtml(research?.longDescriptionHe ?? '') }}
        />
      </div>

      {/* Tags */}
      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-3">
        <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-2">
          <Tag className="w-4 h-4 text-teal-600" />
          Tags ({tags.length})
        </label>
        {chipList(tags, 'tagsHe')}
        <form
          className="flex gap-2 pt-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (addTo(tags, newTag, 'tagsHe')) setNewTag('');
          }}
        >
          <input
            type="text"
            dir="rtl"
            placeholder="New tag"
            value={newTag}
            disabled={isLocked}
            onChange={(e) => setNewTag(e.target.value)}
            className={inputClass}
          />
          <button type="submit" disabled={isLocked || isSaving} className={buttonClass}>
            Add Tag
          </button>
        </form>
      </div>

      {/* Sizes */}
      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-3">
        <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-2">
          <Ruler className="w-4 h-4 text-teal-600" />
          Sizes ({sizes.length})
        </label>
        {chipList(sizes, 'sizeOptions')}
        <form
          className="flex gap-2 pt-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (addTo(sizes, newSize, 'sizeOptions')) setNewSize('');
          }}
        >
          <input
            type="text"
            placeholder="Size (e.g. S, 120x200)"
            value={newSize}
            disabled={isLocked}
            onChange={(e) => setNewSize(e.target.value)}
            className={inputClass}
          />
          <button type="submit" disabled={isLocked || isSaving} className={buttonClass}>
            Add Size
          </button>
        </form>
      </div>

      {/* Colors - read-only */}
      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-3">
        <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-2">
          <Palette className="w-4 h-4 text-teal-600" />
          Colors ({colors.length})
        </label>
        {colors.length === 0 ? (
          <span className="text-xs text-slate-400">Research saw only one colour.</span>
        ) : (
          <div className="flex flex-wrap gap-2">
              {colors.map((c, i) => (
                <span
                  key={c.name}
                  className="inline-flex items-center gap-1.5 px-3 py-1 bg-white border border-slate-200 rounded-xl text-xs text-slate-800"
                >
                  <span className="font-bold">{i + 1}</span>
                  {c.name}
                </span>
              ))}
          </div>
        )}
      </div>
    </div>
  );
};
