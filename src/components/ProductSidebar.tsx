import React, { useState } from 'react';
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
  Trash2
} from 'lucide-react';
import { Product, Job, STAGE_LABELS } from '../types';

interface ProductSidebarProps {
  products: Product[];
  selectedProductId: number | null;
  onSelectProduct: (id: number) => void;
  onOpenNewProductModal: () => void;
  onOpenSettingsModal: () => void;
  onRequestDeleteProduct: (product: Product) => void;
}

export const ProductSidebar: React.FC<ProductSidebarProps> = ({
  products,
  selectedProductId,
  onSelectProduct,
  onOpenNewProductModal,
  onOpenSettingsModal,
  onRequestDeleteProduct,
}) => {
  const [searchTerm, setSearchTerm] = useState('');

  // Titles stay empty until the LLM step fills them in, so searching also matches
  // the product id - that is how rows are told apart in the meantime.
  const filteredProducts = products.filter(p => {
    const term = searchTerm.toLowerCase().trim();
    if (!term) return true;
    return (
      (p.title || '').toLowerCase().includes(term) ||
      `product #${p.id}`.includes(term) ||
      String(p.id).includes(term)
    );
  });

  const formatDate = (iso: string) =>
    new Date(iso).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

  // Live pipeline status, updated by the SSE stream in App.tsx.
  const getJobBadge = (job: Job | null | undefined, isPendingTitle: boolean) => {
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

  return (
    <aside className="w-full md:w-80 lg:w-80 bg-white border-r border-slate-200 flex flex-col h-full shrink-0">
      
      {/* Brand Header */}
      <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-white">
        <div className="flex items-center gap-2.5">
          {/* New 3D AI Badge Logo */}
          <div className="relative w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-500 via-purple-600 to-teal-500 p-0.5 shadow-xs flex items-center justify-center shrink-0">
            <div className="w-full h-full bg-slate-900 rounded-[6px] flex items-center justify-center relative overflow-hidden">
              <div className="absolute inset-0 bg-gradient-to-tr from-indigo-600/30 via-transparent to-teal-400/30 opacity-80" />
              <Box className="w-3.5 h-3.5 text-indigo-300 relative z-10 stroke-[2.2]" />
              <Sparkles className="w-2 h-2 text-teal-300 absolute top-0.5 right-0.5 z-10 animate-pulse" />
            </div>
          </div>
          <h1 className="text-sm font-bold tracking-tight text-slate-900 leading-tight">
            Product Management System
          </h1>
        </div>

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
      <div className="flex-1 overflow-y-auto divide-y divide-slate-100 p-2 space-y-1">
        {filteredProducts.length === 0 ? (
          <div className="p-8 text-center text-slate-400 space-y-2">
            <ImageIcon className="w-8 h-8 mx-auto text-slate-300 stroke-1" />
            <p className="text-xs">No products match your search.</p>
          </div>
        ) : (
          filteredProducts.map((p) => {
            const isSelected = p.id === selectedProductId;
            const mainImg = p.images.find(img => img.inFinalSet) || p.images[0];
            const finalSetCount = p.images.filter(img => img.inFinalSet).length;
            const displayTitle = (p.title && p.title.trim()) ? p.title.trim() : 'Pending AI Product Name';
            const isPendingTitle = !p.title || !p.title.trim();

            return (
              <div
                key={p.id}
                onClick={() => onSelectProduct(p.id)}
                className={`p-3 cursor-pointer transition-all flex gap-3 items-center group relative border ${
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
                    onRequestDeleteProduct(p);
                  }}
                  className="absolute top-2 right-2 z-10 p-1.5 rounded-lg bg-white border border-red-200 text-red-600 opacity-0 group-hover:opacity-100 hover:bg-red-50 hover:text-red-700 transition-all shadow-xs"
                  title="Delete product"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>

                {/* Product Thumbnail */}
                <div className="relative w-12 h-12 rounded-lg bg-slate-100 border border-slate-200 overflow-hidden shrink-0">
                  {mainImg ? (
                    <img
                      src={mainImg.url}
                      alt={displayTitle}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-slate-400">
                      <ImageIcon className="w-5 h-5" />
                    </div>
                  )}
                  <span className="absolute bottom-0 right-0 bg-slate-900/80 text-white text-[8px] font-semibold px-1 rounded-tl">
                    {finalSetCount}/{p.images.length}
                  </span>
                </div>

                {/* Product Meta */}
                {/* DEFERRED: sku, status badge, price and category are not stored yet. */}
                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-mono font-medium text-slate-400 truncate">
                      Product #{p.id}
                    </span>
                    {getJobBadge(p.job, isPendingTitle)}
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
                      mixed Hebrew/latin brand names read correctly. */}
                  {p.titleHe?.trim() && (
                    <p
                      dir="rtl"
                      lang="he"
                      className="text-[11px] text-slate-500 line-clamp-1 text-right"
                    >
                      {p.titleHe}
                    </p>
                  )}

                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span className="text-[10px] text-slate-400">
                      {formatDate(p.createdAt)}
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {p.images.length} {p.images.length === 1 ? 'image' : 'images'}
                    </span>
                  </div>
                </div>

                {/* Arrow indicator */}
                <ArrowRight className={`w-3.5 h-3.5 text-slate-300 group-hover:text-indigo-600 transition-colors shrink-0 ${
                  isSelected ? 'text-indigo-600 translate-x-0.5' : ''
                }`} />
              </div>
            );
          })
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

