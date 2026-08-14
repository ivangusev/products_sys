import React, { useEffect, useState } from 'react';
import { X, Copy, Check, Download, Film } from 'lucide-react';
import { ProductImage } from '../types';

interface ImageLightboxProps {
  image: ProductImage | null;
  fileName: string;
  onClose: () => void;
  onDownload: (url: string, filename: string) => void;
}

export const ImageLightbox: React.FC<ImageLightboxProps> = ({
  image,
  fileName,
  onClose,
  onDownload,
}) => {
  const [copied, setCopied] = useState(false);

  // Fresh "copied" state per image, and close on Escape - the modal has no
  // other affordance for keyboard users to dismiss it.
  useEffect(() => {
    setCopied(false);
    if (!image) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [image, onClose]);

  if (!image) return null;

  const handleCopyLink = async () => {
    try {
      // Absolute, not the stored relative path: a copied link is going somewhere
      // else - a browser tab, a message, WooCommerce - where "/uploads/..." on
      // its own resolves against the wrong host, or against nothing at all.
      await navigator.clipboard.writeText(new URL(image.url, window.location.origin).href);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      console.error('Failed to copy image link', e);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/80 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="relative max-w-5xl w-full max-h-[90vh] flex flex-col items-center gap-3 animate-in fade-in zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* The full asset. A video gets a real player rather than a still:
            opening the lightbox is the only way to watch it, so it autoplays,
            with controls so it can be scrubbed and paused. The poster shows
            during the first frames' buffering, so the enlarged view matches the
            card the user just clicked instead of flashing black.

            key={image.id} is what stops one video's playback from continuing
            into the next: without it React reuses the same <video> element and
            only swaps its src, which several browsers ignore mid-playback. */}
        {image.isVideo ? (
          <video
            key={image.id}
            src={image.url}
            poster={image.posterUrl ?? undefined}
            controls
            autoPlay
            loop
            playsInline
            className="max-w-full max-h-[75vh] rounded-xl shadow-2xl bg-black"
          />
        ) : (
          <img
            src={image.url}
            alt={fileName}
            referrerPolicy="no-referrer"
            className="max-w-full max-h-[75vh] object-contain rounded-xl shadow-2xl bg-white"
          />
        )}

        {/* Toolbar */}
        <div className="flex items-center gap-2 bg-slate-900/90 border border-slate-700/60 rounded-xl px-3 py-2 shadow-lg">
          {image.isVideo && <Film className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
          <span className="text-xs font-mono text-slate-300 max-w-[40vw] truncate" title={fileName}>
            {fileName}
          </span>

          <div className="w-px h-4 bg-slate-700 mx-1" />

          <button
            onClick={handleCopyLink}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-white bg-white/10 hover:bg-white/20 rounded-lg transition-colors"
            title={image.isVideo ? 'Copy link to video' : 'Copy link to image'}
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" />
                Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                {image.isVideo ? 'Copy link to video' : 'Copy link to image'}
              </>
            )}
          </button>

          <button
            onClick={() => onDownload(image.url, fileName)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-white bg-white/10 hover:bg-white/20 rounded-lg transition-colors"
            title={image.isVideo ? 'Download video' : 'Download image'}
          >
            <Download className="w-3.5 h-3.5" />
            Download
          </button>
        </div>

        {/* Close Button */}
        <button
          onClick={onClose}
          className="absolute -top-2 -right-2 sm:top-0 sm:right-0 p-2 text-white bg-slate-900/90 border border-slate-700/60 rounded-full hover:bg-slate-800 transition-colors shadow-lg"
          title="Close"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
