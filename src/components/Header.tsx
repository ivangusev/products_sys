import React from 'react';
import { 
  ShoppingBag, 
  Sparkles, 
  CheckCircle2, 
  Settings, 
  Plus, 
  Zap,
  Boxes,
  Activity
} from 'lucide-react';
import { Product, WooCommerceConfig } from '../types';

interface HeaderProps {
  products: Product[];
  wooConfig: WooCommerceConfig;
  onOpenWooModal: () => void;
  onOpenNewProductModal: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  products,
  wooConfig,
  onOpenWooModal,
  onOpenNewProductModal,
}) => {
  const totalProducts = products.length;
  const totalImages = products.reduce((acc, p) => acc + p.images.length, 0);
  // DEFERRED: "Ready Sets" and "Synced" counted product.status, which is not stored yet.

  return (
    <header className="bg-white border-b border-slate-200 sticky top-0 z-30 shadow-xs">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          
          {/* Logo & Application Title */}
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-indigo-600 text-white flex items-center justify-center shadow-xs">
              <Zap className="w-5 h-5 fill-white/20" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-bold text-slate-900 text-lg tracking-tight flex items-center gap-2">
                  WooBridge
                </h1>
                <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold tracking-wider uppercase bg-indigo-50 text-indigo-700 border border-indigo-100">
                  Automation Engine
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Supplier AI Image Studio & NasBridge Pipeline
              </p>
            </div>
          </div>

          {/* Quick Metrics Bar */}
          <div className="hidden md:flex items-center gap-6 bg-slate-50 border border-slate-200/80 rounded-xl px-4 py-1.5">
            <div className="flex items-center gap-2">
              <Boxes className="w-4 h-4 text-slate-500" />
              <div>
                <span className="text-xs text-slate-500 font-medium">Products: </span>
                <span className="text-xs font-bold text-slate-900">{totalProducts}</span>
              </div>
            </div>

            <div className="h-4 w-px bg-slate-200" />

            {/* DEFERRED: product.status is not stored yet, so these two read as unavailable. */}
            <div className="flex items-center gap-2 opacity-40" title="Not available yet - product status is not stored">
              <Sparkles className="w-4 h-4 text-amber-500" />
              <div>
                <span className="text-xs text-slate-500 font-medium">Ready Sets: </span>
                <span className="text-xs font-bold text-slate-900">&mdash;</span>
              </div>
            </div>

            <div className="h-4 w-px bg-slate-200" />

            <div className="flex items-center gap-2 opacity-40" title="Not available yet - product status is not stored">
              <CheckCircle2 className="w-4 h-4 text-emerald-500" />
              <div>
                <span className="text-xs text-slate-500 font-medium">Synced: </span>
                <span className="text-xs font-bold text-slate-900">&mdash;</span>
              </div>
            </div>

            <div className="h-4 w-px bg-slate-200" />

            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-indigo-600" />
              <div>
                <span className="text-xs text-slate-500 font-medium">Images: </span>
                <span className="text-xs font-bold text-slate-900">{totalImages}</span>
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center gap-2.5">
            <button
              onClick={onOpenWooModal}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors shadow-2xs"
              title="Configure WooCommerce Credentials"
            >
              <Settings className="w-3.5 h-3.5 text-slate-500" />
              <span className="hidden sm:inline">WooCommerce Settings</span>
            </button>

            <button
              onClick={onOpenNewProductModal}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 transition-colors shadow-xs"
            >
              <Plus className="w-4 h-4" />
              <span>Import Supplier Product</span>
            </button>
          </div>

        </div>
      </div>
    </header>
  );
};
