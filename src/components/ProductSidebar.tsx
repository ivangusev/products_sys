import React, { useState } from 'react';
import { 
  Search, 
  CheckCircle2, 
  Clock, 
  ArrowRight,
  Plus,
  Image as ImageIcon,
  Settings,
  Sparkles,
  Box,
  Layers
} from 'lucide-react';
import { Product, ProductStatus } from '../types';

interface ProductSidebarProps {
  products: Product[];
  selectedProductId: string | null;
  onSelectProduct: (id: string) => void;
  onOpenNewProductModal: () => void;
  onOpenSettingsModal: () => void;
}

export const ProductSidebar: React.FC<ProductSidebarProps> = ({
  products,
  selectedProductId,
  onSelectProduct,
  onOpenNewProductModal,
  onOpenSettingsModal,
}) => {
  const [searchTerm, setSearchTerm] = useState('');

  const filteredProducts = products.filter(p => {
    const titleToSearch = (p.title && p.title.trim()) ? p.title : 'Pending AI Product Name';
    return titleToSearch.toLowerCase().includes(searchTerm.toLowerCase()) ||
      p.sku.toLowerCase().includes(searchTerm.toLowerCase()) ||
      p.originalSupplierTitle.toLowerCase().includes(searchTerm.toLowerCase());
  });

  const getStatusBadge = (status: ProductStatus, imageCount: number, finalCount: number) => {
    // 1. Draft status
    if (status === 'draft') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
          <Clock className="w-2.5 h-2.5 text-slate-500" />
          <span>Draft</span>
        </span>
      );
    }

    // 2. In Processing status (enhancing or nasbridge_processed)
    if (status === 'enhancing' || status === 'nasbridge_processed') {
      return (
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200/80 shadow-2xs whitespace-nowrap shrink-0">
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-indigo-600"></span>
          </span>
          <span>In Processing</span>
        </span>
      );
    }

    // 3. Ready status (final_set_ready or delivered)
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 shadow-2xs">
        <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600" />
        <span>Ready</span>
      </span>
    );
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
          <button
            onClick={onOpenNewProductModal}
            className="text-xs text-indigo-600 hover:text-indigo-700 font-semibold flex items-center gap-1 bg-indigo-50 px-2.5 py-1 rounded-md border border-indigo-100 hover:bg-indigo-100 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" /> Import
          </button>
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
                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-mono font-medium text-slate-400 truncate">
                      {p.sku}
                    </span>
                    {getStatusBadge(p.status, p.images.length, finalSetCount)}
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

                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span className="font-semibold text-slate-700">
                      ${p.price.toFixed(2)}
                    </span>
                    <span className="text-[10px] text-slate-400 truncate max-w-[100px]">
                      {p.category}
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

