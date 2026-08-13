import React from 'react';
import { AlertTriangle, Loader2, Trash2, X } from 'lucide-react';

interface DeleteProductConfirmModalProps {
  /** Only id/title are shown here, so this accepts either a full Product
   *  (deleting from the open workspace) or a lightweight ProductSummary
   *  (deleting from the sidebar row). */
  product: { id: number; title: string } | null;
  isDeleting: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

// Shared by both delete entry points (the workspace header button and the
// sidebar's per-row trash icon) so there is exactly one confirmation copy and
// one delete code path to keep correct.
export const DeleteProductConfirmModal: React.FC<DeleteProductConfirmModalProps> = ({
  product,
  isDeleting,
  error,
  onConfirm,
  onCancel,
}) => {
  if (!product) return null;

  const displayTitle = product.title?.trim() || `Product #${product.id}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-200">

        {/* Modal Header */}
        <div className="p-4 sm:p-5 border-b border-slate-200 flex items-center justify-between bg-red-800 text-white">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-white/10 text-white border border-white/20 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <h3 className="text-sm font-semibold text-white leading-tight">
              Delete Product
            </h3>
          </div>
          <button
            onClick={onCancel}
            disabled={isDeleting}
            className="text-white/70 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-5 space-y-4">
          <p className="text-sm text-slate-800">
            Permanently delete <span className="font-semibold">{displayTitle}</span>?
          </p>
          <p className="text-xs text-slate-500 leading-relaxed">
            This action cannot be undone. It will permanently delete all information and
            every image for this product only - including uploaded, enhanced, and
            AI-generated images.
          </p>

          {error && (
            <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl">
              {error}
            </div>
          )}

          {/* Action Footer */}
          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={isDeleting}
              className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors disabled:opacity-50"
            >
              Cancel
            </button>

            <button
              type="button"
              onClick={onConfirm}
              disabled={isDeleting}
              className="px-5 py-2 text-xs font-semibold text-white bg-red-800 hover:bg-red-900 disabled:opacity-50 rounded-xl transition-colors shadow-xs flex items-center gap-2"
            >
              {isDeleting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Deleting...
                </>
              ) : (
                <>
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete Permanently
                </>
              )}
            </button>
          </div>
        </div>

      </div>
    </div>
  );
};
