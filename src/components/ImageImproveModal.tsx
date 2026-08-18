import React, { useEffect, useState } from 'react';
import { X, Sparkles, Wand2, Loader2, Info } from 'lucide-react';
import { ProductImage } from '../types';

interface ImageImproveModalProps {
  image: ProductImage | null;
  productTitle: string;
  isOpen: boolean;
  onClose: () => void;
  onImprove: (imageId: number, prompt: string) => Promise<void>;
}

export const ImageImproveModal: React.FC<ImageImproveModalProps> = ({
  image,
  productTitle,
  isOpen,
  onClose,
  onImprove,
}) => {
  const [prompt, setPrompt] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Fresh form every time a different image is opened, rather than leaking
  // the previous image's prompt or error into this one.
  useEffect(() => {
    setPrompt('');
    setErrorMsg(null);
  }, [image?.id]);

  if (!isOpen || !image) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;

    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      await onImprove(image.id, prompt);
      setPrompt('');
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to improve image.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl max-w-xl w-full shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        
        {/* Modal Header */}
        <div className="p-4 sm:p-5 border-b border-slate-200 flex items-center justify-between bg-slate-900 text-white">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-teal-500/20 text-teal-300 border border-teal-500/30 flex items-center justify-center">
              <Wand2 className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">
                Improve Image
              </h3>
              <p className="text-xs text-slate-300">
                Edit this image with your own AI instruction - the original is kept
              </p>
            </div>
          </div>
          {/* Never disabled, even mid-edit: the request is already with the
              server, which finishes it whether this is on screen or not, so
              trapping the user here would prevent nothing. */}
          <button
            onClick={onClose}
            title={isSubmitting ? 'Close - the edit carries on in the background' : 'Close'}
            className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4">

          {/* Big Image Preview - No captions */}
          <div className="relative w-full bg-slate-950 rounded-xl overflow-hidden border border-slate-200/80 shadow-inner flex items-center justify-center min-h-[260px] max-h-[380px] p-2">
            <img
              src={image.url}
              alt="Preview"
              referrerPolicy="no-referrer"
              className="w-full h-full max-h-[360px] object-contain rounded-lg"
            />
          </div>

          {/* Prompt Text Area Input */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Your Instruction
            </label>
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Tell the AI what to change (e.g., 'Place product in a bright sunlit Scandinavian interior with soft natural background shadows')..."
              disabled={isSubmitting}
              className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all resize-none disabled:opacity-60"
              required
            />
            <p className="mt-1 text-[11px] text-slate-400">
              {isSubmitting
                ? "This carries on if you close the window - the new image appears by itself when it's done. It usually takes under a minute."
                : "This adds the AI's edited version as a new image and stars it for delivery. The original is kept, unstarred, so you can go back to it."}
            </p>
          </div>

          {/* Error Banner */}
          {errorMsg && (
            <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-start gap-2">
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Footer Actions */}
          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
            {/* "Cancel" would be a lie once the request is in flight - nothing
                here can call it back - so it becomes "Close" instead. */}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors"
            >
              {isSubmitting ? 'Close' : 'Cancel'}
            </button>

            <button
              type="submit"
              disabled={isSubmitting || !prompt.trim()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-xl hover:bg-slate-800 disabled:opacity-50 transition-colors shadow-2xs"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-400" />
                  Processing...
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5 text-teal-400" />
                  Generate Improved Image
                </>
              )}
            </button>
          </div>

        </form>
      </div>
    </div>
  );
};
