import React, { useState, useRef, useMemo, useCallback, useEffect, useLayoutEffect } from 'react';
import {
  Search,
  Clock,
  ArrowRight,
  Plus,
  Image as ImageIcon,
  Settings,
  Sparkles,
  Box,
  Loader2,
  AlertCircle,
  Trash2,
  Film,
  Play
} from 'lucide-react';
import { ProductSummary, Job, STAGE_LABELS, isJobActive } from '../types';

interface ProductSidebarProps {
  products: ProductSummary[];
  selectedProductId: number | null;
  onSelectProduct: (id: number) => void;
  /** Closes whatever is open and returns to "/" - the brand mark is the way back. */
  onGoHome: () => void;
  onOpenNewProductModal: () => void;
  onOpenSettingsModal: () => void;
  onRequestDeleteProduct: (product: ProductSummary) => void;
}

// The catalog is meant to hold a thousand products, so the list is windowed:
// only the rows on screen exist in the DOM. That needs every row to be exactly
// the same height, which is why the Hebrew name below always occupies its line
// even when there isn't one - a row that grows would put every row after it at
// the wrong offset.
const ROW_HEIGHT = 104; // card + the gap beneath it
const ROW_GAP = 8;
/** Breathing room at the top and bottom of the scroll area. */
const LIST_PAD = 8;
/** Rows rendered beyond the viewport, so a fast scroll doesn't show blanks. */
const OVERSCAN = 4;

// One formatter for the whole list rather than a toLocaleDateString call per row
// per render - building an Intl formatter is the expensive part, and at a
// thousand rows it is the single most costly thing in the render.
const dateFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

// Live pipeline status, updated by the SSE stream in App.tsx.
const JobBadge: React.FC<{ job: Job | null | undefined; isPendingTitle: boolean }> = ({
  job,
  isPendingTitle,
}) => {
  if (job?.status === 'queued' || job?.status === 'running') {
    // The row is narrow, so the stage name goes in the tooltip and the badge
    // shows only the count - enough to see the run is advancing.
    const stage = job.stage ? STAGE_LABELS[job.stage] ?? job.stage : null;
    const progress = job.stageTotal > 0 ? `${job.stageIndex}/${job.stageTotal}` : null;

    return (
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 shrink-0"
        title={stage ? `${stage}${progress ? ` ${progress}` : ''}` : undefined}
      >
        <Loader2 className="w-2.5 h-2.5 animate-spin" />
        <span>{job.status === 'queued' ? 'Queued' : progress || 'Working'}</span>
      </span>
    );
  }

  if (job?.status === 'failed') {
    return (
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-50 text-red-700 border border-red-200 shrink-0"
        title={job.error || undefined}
      >
        <AlertCircle className="w-2.5 h-2.5" />
        <span>Failed</span>
      </span>
    );
  }

  if (isPendingTitle) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 shrink-0">
        <Clock className="w-2.5 h-2.5 text-amber-600" />
        <span>Pending AI</span>
      </span>
    );
  }

  return null;
};

interface ProductRowProps {
  product: ProductSummary;
  isSelected: boolean;
  onSelect: (id: number) => void;
  onDelete: (product: ProductSummary) => void;
}

/**
 * Memoized, and given callbacks that never change identity (see the sidebar
 * below), so that a job event - which arrives several times a second during a
 * run and replaces the products array - re-renders only the row whose job
 * actually changed, instead of every row in the catalog.
 */
const ProductRow = React.memo<ProductRowProps>(({ product: p, isSelected, onSelect, onDelete }) => {
  const mainImg = p.coverImage;
  const displayTitle = (p.title && p.title.trim()) ? p.title.trim() : 'Pending AI Product Name';
  const isPendingTitle = !p.title || !p.title.trim();

  return (
    <div style={{ height: ROW_HEIGHT, paddingBottom: ROW_GAP }}>
      <div
        onClick={() => onSelect(p.id)}
        className={`h-full p-2.5 cursor-pointer transition-colors flex gap-3 items-center group relative border overflow-hidden ${
          isSelected
            ? 'bg-indigo-50/80 border-indigo-200 rounded-xl shadow-2xs'
            : 'hover:bg-slate-50/80 border-transparent rounded-xl'
        }`}
      >
        {/* Delete Trigger - hidden until the row is hovered, so the list
            stays clean and a delete is never one accidental click away. */}
        <button
          onClick={(e) => {
            e.stopPropagation();
            onDelete(p);
          }}
          className="absolute top-2 right-2 z-10 p-1.5 rounded-lg bg-white border border-red-200 text-red-600 opacity-0 group-hover:opacity-100 hover:bg-red-50 hover:text-red-700 transition-all shadow-xs"
          title="Delete product"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>

        {/* Product Thumbnail. thumbUrl is a cached 96px crop - pointing this at
            the original would download a 1600px image to paint 48 pixels.
            On a video that crop is of the extracted key frame; if there is no
            frame there is nothing to draw, and falling back to `url` would put
            an mp4 in an <img>, so a video icon stands in instead. */}
        <div className="relative w-12 h-12 rounded-lg bg-slate-100 border border-slate-200 overflow-hidden shrink-0">
          {mainImg && (mainImg.thumbUrl || !mainImg.isVideo) ? (
            <img
              src={mainImg.thumbUrl || mainImg.url}
              alt=""
              width={48}
              height={48}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-slate-400">
              {mainImg?.isVideo ? <Film className="w-5 h-5" /> : <ImageIcon className="w-5 h-5" />}
            </div>
          )}
          {/* A cover that is a video reads as a still otherwise. */}
          {mainImg?.isVideo && mainImg.thumbUrl && (
            <span className="absolute inset-0 flex items-center justify-center bg-slate-900/25">
              <Play className="w-4 h-4 text-white fill-white drop-shadow" />
            </span>
          )}
          <span className="absolute bottom-0 right-0 bg-slate-900/80 text-white text-[8px] font-semibold px-1 rounded-tl">
            {p.finalSetCount}/{p.imageCount}
          </span>
        </div>

        {/* Product Meta */}
        {/* DEFERRED: sku, status badge, price and category are not stored yet. */}
        <div className="flex-1 min-w-0 space-y-0.5">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-mono font-medium text-slate-400 truncate">
              Product #{p.id}
            </span>
            <JobBadge job={p.job} isPendingTitle={isPendingTitle} />
          </div>

          <h3 className={`text-xs leading-snug line-clamp-1 ${
            isPendingTitle
              ? 'text-amber-600 italic font-medium'
              : isSelected
              ? 'text-indigo-900 font-semibold'
              : 'text-slate-800 group-hover:text-indigo-600 font-medium'
          }`}>
            {displayTitle}
          </h3>

          {/* The Hebrew name, when the pipeline has produced one. RTL so
              mixed Hebrew/latin brand names read correctly. The line is kept
              even when empty - see ROW_HEIGHT. */}
          <p
            dir="rtl"
            lang="he"
            className="text-[11px] leading-tight text-slate-500 line-clamp-1 text-right"
          >
            {p.titleHe?.trim() || ' '}
          </p>

          <div className="flex items-center justify-between text-[11px] text-slate-500">
            <span className="text-[10px] text-slate-400">
              {dateFormatter.format(new Date(p.createdAt))}
            </span>
            <span className="text-[10px] text-slate-400">
              {p.imageCount} {p.imageCount === 1 ? 'image' : 'images'}
            </span>
          </div>
        </div>

        {/* Arrow indicator */}
        <ArrowRight className={`w-3.5 h-3.5 text-slate-300 group-hover:text-indigo-600 transition-colors shrink-0 ${
          isSelected ? 'text-indigo-600 translate-x-0.5' : ''
        }`} />
      </div>
    </div>
  );
});

ProductRow.displayName = 'ProductRow';

export const ProductSidebar: React.FC<ProductSidebarProps> = ({
  products,
  selectedProductId,
  onSelectProduct,
  onGoHome,
  onOpenNewProductModal,
  onOpenSettingsModal,
  onRequestDeleteProduct,
}) => {
  const [searchTerm, setSearchTerm] = useState('');

  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);

  // App passes fresh arrow functions on every render, which would make every
  // row's props differ and defeat React.memo. Keep the latest ones in a ref and
  // hand the rows wrappers that never change identity.
  const handlers = useRef({ onSelectProduct, onRequestDeleteProduct });
  useEffect(() => {
    handlers.current = { onSelectProduct, onRequestDeleteProduct };
  });

  const handleSelect = useCallback((id: number) => handlers.current.onSelectProduct(id), []);
  const handleDelete = useCallback(
    (product: ProductSummary) => handlers.current.onRequestDeleteProduct(product),
    []
  );

  // Titles stay empty until the LLM step fills them in, so searching also matches
  // the product id - that is how rows are told apart in the meantime. Memoized
  // because it runs over the whole catalog and the array identity changes on
  // every job event, not only when the search box does.
  const filteredProducts = useMemo(() => {
    const term = searchTerm.toLowerCase().trim();
    if (!term) return products;
    return products.filter(
      (p) =>
        (p.title || '').toLowerCase().includes(term) ||
        (p.titleHe || '').toLowerCase().includes(term) ||
        `product #${p.id}`.includes(term) ||
        String(p.id).includes(term)
    );
  }, [products, searchTerm]);

  // The window itself: which slice of the list is actually on screen.
  const total = filteredProducts.length;
  const firstVisible = Math.max(
    0,
    Math.floor((scrollTop - LIST_PAD) / ROW_HEIGHT) - OVERSCAN
  );
  const lastVisible = Math.min(
    total,
    firstVisible + Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2 + 1
  );
  const windowed = filteredProducts.slice(firstVisible, lastVisible);

  // Layout effect, not a plain one: the first paint needs a real height, or it
  // would render a single row and then visibly fill in.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setViewportHeight(el.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A new search starts at the top; otherwise the old scroll offset can land
  // past the end of a much shorter list.
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setScrollTop(0);
  }, [searchTerm]);

  // With the list windowed, a product selected from a URL is not merely
  // off-screen - it isn't rendered at all, so the sidebar would look like
  // nothing is selected. Bring it into view once, when the selection changes.
  const revealed = useRef<number | null>(null);
  useEffect(() => {
    if (selectedProductId === null) {
      revealed.current = null;
      return;
    }
    if (revealed.current === selectedProductId) return;

    const index = filteredProducts.findIndex((p) => p.id === selectedProductId);
    // Not in the list yet (still loading) or filtered out - leave `revealed`
    // unset so this runs again if it does show up.
    if (index < 0) return;
    revealed.current = selectedProductId;

    const el = scrollRef.current;
    if (!el) return;
    const rowTop = LIST_PAD + index * ROW_HEIGHT;
    // Only scroll when the row is genuinely out of view, so clicking a visible
    // row never yanks the list around under the cursor.
    if (rowTop < el.scrollTop || rowTop + ROW_HEIGHT > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, rowTop - el.clientHeight / 2 + ROW_HEIGHT / 2);
      setScrollTop(el.scrollTop);
    }
  }, [selectedProductId, filteredProducts]);

  /**
   * How many products have a run going, anywhere in the catalog.
   *
   * The brand mark is the one thing on screen at all times, so it is where "is
   * this application busy" belongs - the per-product badges only say so for the
   * rows that happen to be scrolled into view, and the tracker only for the
   * product that happens to be open.
   */
  const busyCount = products.filter((p) => isJobActive(p.job)).length;

  return (
    <aside className="w-full md:w-80 lg:w-80 bg-white border-r border-slate-200 flex flex-col h-full shrink-0">

      {/* Brand Header */}
      <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-white">
        {/* The way back to "/" from anywhere - a product page has no other. */}
        <button
          type="button"
          onClick={onGoHome}
          className="flex items-center gap-2.5 text-left rounded-lg -m-1 p-1 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 transition-colors group"
          title={
            busyCount > 0
              ? `${busyCount} product${busyCount === 1 ? '' : 's'} processing - click to go to the catalog`
              : 'Go to the catalog'
          }
        >
          {/* New 3D AI Badge Logo */}
          <div className="relative w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-500 via-purple-600 to-teal-500 p-0.5 shadow-xs flex items-center justify-center shrink-0">
            {/* A run anywhere in the catalog, pulsing outwards from the mark. */}
            {busyCount > 0 && (
              <span className="absolute -inset-1 rounded-xl bg-indigo-500/40 animate-ping" />
            )}
            <div
              className={`w-full h-full bg-slate-900 rounded-[6px] flex items-center justify-center relative overflow-hidden ${
                busyCount > 0 ? 'animate-pulse' : ''
              }`}
            >
              <div className="absolute inset-0 bg-gradient-to-tr from-indigo-600/30 via-transparent to-teal-400/30 opacity-80" />
              <Box className="w-3.5 h-3.5 text-indigo-300 relative z-10 stroke-[2.2]" />
              <Sparkles className="w-2 h-2 text-teal-300 absolute top-0.5 right-0.5 z-10 animate-pulse" />
            </div>
          </div>
          <h1 className="text-sm font-bold tracking-tight text-slate-900 leading-tight group-hover:text-indigo-700 transition-colors">
            Product Management System
          </h1>
        </button>

        <button
          onClick={onOpenSettingsModal}
          className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md transition-colors"
          title="System Settings"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>

      {/* Sidebar Header & Controls */}
      <div className="p-4 border-b border-slate-100 space-y-3 bg-white">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Products Catalog ({products.length})
          </h2>
        </div>

        {/* Search Input */}
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search products..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-indigo-500 focus:border-indigo-500 transition-all"
          />
        </div>
      </div>

      {/* Product List Item Scroll Area */}
      <div
        ref={scrollRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="flex-1 overflow-y-auto px-2"
      >
        {total === 0 ? (
          <div className="p-8 text-center text-slate-400 space-y-2">
            <ImageIcon className="w-8 h-8 mx-auto text-slate-300 stroke-1" />
            <p className="text-xs">No products match your search.</p>
          </div>
        ) : (
          // The spacer holds the full scroll height of every row; only the
          // visible slice is rendered, positioned at its real offset inside it.
          <div style={{ height: total * ROW_HEIGHT + LIST_PAD * 2 }} className="relative">
            <div
              style={{ position: 'absolute', top: LIST_PAD + firstVisible * ROW_HEIGHT, left: 0, right: 0 }}
            >
              {windowed.map((p) => (
                <ProductRow
                  key={p.id}
                  product={p}
                  isSelected={p.id === selectedProductId}
                  onSelect={handleSelect}
                  onDelete={handleDelete}
                />
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Bottom New Product Button */}
      <div className="p-3 border-t border-slate-100 bg-white">
        <button
          onClick={onOpenNewProductModal}
          className="w-full py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 shadow-2xs"
        >
          <Plus className="w-4 h-4" /> New Product +
        </button>
      </div>
    </aside>
  );
};
