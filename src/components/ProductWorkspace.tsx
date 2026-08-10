import React, { useState } from 'react';
import JSZip from 'jszip';
import { 
  Sparkles, 
  Zap, 
  CheckCircle2, 
  Download, 
  Wand2, 
  Trash2, 
  Plus, 
  Layers, 
  Image as ImageIcon, 
  Sliders, 
  Send, 
  Code, 
  FileText, 
  Tag, 
  Palette, 
  Ruler, 
  DollarSign, 
  Loader2, 
  Check, 
  Play,
  Star, 
  Eye, 
  Grid,
  Info,
  ExternalLink,
  ChevronRight,
  Filter,
  Upload,
  X
} from 'lucide-react';
import { Product, ProductImage, ImageSource, ImageTag, ProductColor } from '../types';

interface ProductWorkspaceProps {
  product: Product | null;
  onUpdateProduct: (updated: Product) => void;
  onOpenImproveModal: (img: ProductImage) => void;
  onRunAiEnhanceAll: (productId: string) => Promise<void>;
  onRunNasBridgePipeline: (productId: string) => Promise<void>;
  onAutoCreateFinalSet: (productId: string) => Promise<void>;
  onDeliverToWooCommerce: (productId: string) => Promise<void>;
  onDeleteProduct: (productId: string) => void;
  onOpenUploadModal?: () => void;
}

export const ProductWorkspace: React.FC<ProductWorkspaceProps> = ({
  product,
  onUpdateProduct,
  onOpenImproveModal,
  onRunAiEnhanceAll,
  onRunNasBridgePipeline,
  onAutoCreateFinalSet,
  onDeliverToWooCommerce,
  onDeleteProduct,
  onOpenUploadModal,
}) => {
  const [activeTab, setActiveTab] = useState<'images' | 'specs' | 'woocommerce'>('images');
  const [imageFilter, setImageFilter] = useState<'all' | 'final' | 'raw' | 'ai' | 'nasbridge'>('all');

  // Loading states for pipeline buttons
  const [isEnhancing, setIsEnhancing] = useState(false);
  const [isNasBridgeRunning, setIsNasBridgeRunning] = useState(false);
  const [isAutoFinalSetRunning, setIsAutoFinalSetRunning] = useState(false);
  const [isDelivering, setIsDelivering] = useState(false);
  const [isZipping, setIsZipping] = useState(false);

  // New Image Upload Modal state
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [newImageUrl, setNewImageUrl] = useState('');
  const [newImageTag, setNewImageTag] = useState<ImageTag>('NAS');

  // New Color swatch state
  const [newColorName, setNewColorName] = useState('');
  const [newColorHex, setNewColorHex] = useState('#3b82f6');

  // New Size state
  const [newSizeInput, setNewSizeInput] = useState('');

  if (!product) {
    return (
      <main className="flex-1 bg-slate-50 flex items-center justify-center p-8 text-center text-slate-400">
        <div className="max-w-md space-y-3">
          <Layers className="w-12 h-12 mx-auto text-slate-300 stroke-1" />
          <h3 className="text-base font-semibold text-slate-700">No Product Selected</h3>
          <p className="text-xs text-slate-500">
            Select a product from the left catalog sidebar or import a new supplier item to get started.
          </p>
        </div>
      </main>
    );
  }

  // Helper for generating image file names according to system rules
  const getImageFileName = (img: ProductImage, idx: number): string => {
    const titleText = product.title.trim() || 'Product';
    const mainTag = img.tags[0] || 'NAS';

    if (img.source === 'raw_supplier') {
      const rawList = product.images.filter((i) => i.source === 'raw_supplier');
      const rawPos = rawList.findIndex((i) => i.id === img.id);
      const num = rawPos >= 0 ? rawPos + 1 : idx + 1;
      return `225 (${num}).png`;
    }

    if (mainTag === 'lifestyle') {
      const slug = titleText.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      return `${slug || 'product'}-lifestyle-setting.jpg`;
    }

    // AI enhanced images (excluding lifestyle)
    const aiList = product.images.filter((i) => i.source !== 'raw_supplier' && !i.tags.includes('lifestyle'));
    const aiPos = aiList.findIndex((i) => i.id === img.id);
    const num = aiPos >= 0 ? aiPos + 1 : idx + 1;
    return `${titleText} (${num}).jpg`;
  };

  // Filtered Images
  const filteredImages = product.images.filter((img) => {
    if (imageFilter === 'final') return img.inFinalSet;
    if (imageFilter === 'raw') return img.source === 'raw_supplier';
    if (imageFilter === 'ai') return img.source === 'gpt_enhanced' || img.source === 'nanobanana';
    if (imageFilter === 'nasbridge') return img.source === 'nasbridge';
    return true;
  });

  const finalSetImages = product.images.filter((img) => img.inFinalSet && img.source !== 'raw_supplier');

  // Handlers for Pipeline Actions
  const handleEnhanceAll = async () => {
    setIsEnhancing(true);
    try {
      await onRunAiEnhanceAll(product.id);
    } catch (e) {
      console.error(e);
    } finally {
      setIsEnhancing(false);
    }
  };

  const handleNasBridge = async () => {
    setIsNasBridgeRunning(true);
    try {
      await onRunNasBridgePipeline(product.id);
    } catch (e) {
      console.error(e);
    } finally {
      setIsNasBridgeRunning(false);
    }
  };

  const handleAutoFinalSet = async () => {
    setIsAutoFinalSetRunning(true);
    try {
      await onAutoCreateFinalSet(product.id);
    } catch (e) {
      console.error(e);
    } finally {
      setIsAutoFinalSetRunning(false);
    }
  };

  const handleDeliverToWoo = async () => {
    setIsDelivering(true);
    try {
      await onDeliverToWooCommerce(product.id);
    } catch (e) {
      console.error(e);
    } finally {
      setIsDelivering(false);
    }
  };

  // Toggle Final Set inclusion for a specific image (raw supplier images excluded)
  const handleToggleFinalSet = async (imageId: string) => {
    const targetImg = product.images.find((i) => i.id === imageId);
    if (targetImg?.source === 'raw_supplier') return;

    const updatedImages = product.images.map((img) =>
      img.id === imageId ? { ...img, inFinalSet: !img.inFinalSet } : img
    );
    const updatedProduct = { ...product, images: updatedImages, updatedAt: new Date().toISOString() };
    onUpdateProduct(updatedProduct);

    await fetch(`/api/products/${product.id}/images/${imageId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inFinalSet: !targetImg?.inFinalSet }),
    });
  };

  // Delete image
  const handleDeleteImage = async (imageId: string) => {
    const updatedImages = product.images.filter((img) => img.id !== imageId);
    onUpdateProduct({ ...product, images: updatedImages, updatedAt: new Date().toISOString() });

    await fetch(`/api/products/${product.id}/images/${imageId}`, {
      method: 'DELETE',
    });
  };

  // Add manually uploaded / link image via Modal
  const handleModalUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newImageUrl.trim()) return;

    const res = await fetch(`/api/products/${product.id}/images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: newImageUrl.trim(),
        source: 'raw_supplier',
        tags: [newImageTag],
      }),
    });
    const data = await res.json();
    if (data.success && data.product) {
      onUpdateProduct(data.product);
      setNewImageUrl('');
      setIsUploadModalOpen(false);
    }
  };

  // Single Image Downloader
  const downloadSingleImage = (url: string, filename: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.target = '_blank';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  // Download ZIP (Final set or All images)
  const downloadZipPack = async (onlyFinalSet: boolean) => {
    setIsZipping(true);
    try {
      const zip = new JSZip();
      const imagesToDownload = onlyFinalSet ? finalSetImages : product.images;
      const folderName = `${product.sku.replace(/[^a-zA-Z0-9_-]/g, '_')}_${onlyFinalSet ? 'FINAL_SET' : 'ALL_IMAGES'}`;
      const folder = zip.folder(folderName);

      for (let i = 0; i < imagesToDownload.length; i++) {
        const img = imagesToDownload[i];
        try {
          const resp = await fetch(img.url, { mode: 'cors' });
          const blob = await resp.blob();
          const ext = blob.type.split('/')[1] || 'jpg';
          const name = `${product.sku}_${img.source}_${img.tags.join('-') || 'photo'}_${i + 1}.${ext}`;
          folder?.file(name, blob);
        } catch (e) {
          console.warn('Cors fallback download for zip', e);
        }
      }

      const content = await zip.generateAsync({ type: 'blob' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(content);
      link.download = `${folderName}.zip`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      console.error('ZIP generation failed', err);
    } finally {
      setIsZipping(false);
    }
  };

  // Colors & Specs Editing
  const handleAddColor = () => {
    if (!newColorName.trim()) return;
    const newColor: ProductColor = {
      id: `c-${Date.now().toString().slice(-4)}`,
      name: newColorName.trim(),
      hex: newColorHex,
    };
    const updated = { ...product, colors: [...product.colors, newColor] };
    onUpdateProduct(updated);
    setNewColorName('');
  };

  const handleRemoveColor = (id: string) => {
    const updated = { ...product, colors: product.colors.filter((c) => c.id !== id) };
    onUpdateProduct(updated);
  };

  const handleAddSize = () => {
    if (!newSizeInput.trim() || product.sizes.includes(newSizeInput.trim())) return;
    const updated = { ...product, sizes: [...product.sizes, newSizeInput.trim()] };
    onUpdateProduct(updated);
    setNewSizeInput('');
  };

  const handleRemoveSize = (sz: string) => {
    const updated = { ...product, sizes: product.sizes.filter((s) => s !== sz) };
    onUpdateProduct(updated);
  };

  const handleMetadataChange = (field: keyof Product, value: any) => {
    onUpdateProduct({ ...product, [field]: value, updatedAt: new Date().toISOString() });
  };

  const handleDimensionChange = (key: keyof Product['dimensions'], value: number) => {
    onUpdateProduct({
      ...product,
      dimensions: { ...product.dimensions, [key]: value },
      updatedAt: new Date().toISOString(),
    });
  };

  // Helper Badge Color for Source
  const getSourceBadge = (source: ImageSource) => {
    switch (source) {
      case 'raw_supplier':
        return (
          <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-slate-800 text-slate-200 shadow-xs">
            Supplier Raw
          </span>
        );
      case 'gpt_enhanced':
      case 'nanobanana':
        return (
          <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-purple-100 text-purple-800 border border-purple-200 shadow-xs">
            GPT created
          </span>
        );
      case 'nasbridge':
        return (
          <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-cyan-100 text-cyan-800 border border-cyan-300 shadow-xs">
            NAS
          </span>
        );
    }
  };

  return (
    <main className="flex-1 bg-slate-50 overflow-y-auto h-full flex flex-col min-w-0">
      
      {/* Product Top Header Bar */}
      <div className="bg-white border-b border-slate-200 p-4 sm:p-6 shadow-2xs">
        <div className="max-w-6xl mx-auto space-y-4">
          
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            
            <div className="flex items-center gap-3 flex-wrap">
              <h2 className="text-xl font-bold text-slate-900 tracking-tight">
                {product.title.trim() || 'Pending AI Product Name'}
              </h2>
              {!product.title.trim() && (
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200 uppercase tracking-wider">
                  Pending AI Title
                </span>
              )}

              {/* Upload Images Button Beside Product Title */}
              <button
                onClick={() => onOpenUploadModal?.()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white rounded-md transition-colors shadow-xs ml-2"
                title="Upload or add new raw supplier images to product"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload Images</span>
              </button>
            </div>

            {/* WooCommerce Delivery Action */}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                onClick={handleDeliverToWoo}
                disabled={isDelivering || finalSetImages.length === 0}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white rounded-md transition-colors shadow-xs disabled:opacity-50"
                title="One-click deliver product and curated image set to WooCommerce"
              >
                {isDelivering ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>🚀 Deliver to WooCommerce</span>
              </button>
            </div>

          </div>

          {/* Workflow Progress / Step Indication Bar */}
          {(() => {
            const hasGptImages = product.images.some(img => img.source === 'gpt_enhanced' || img.source === 'nanobanana');
            const hasNasImages = product.images.some(img => img.source === 'nasbridge');
            const isReady = product.status === 'final_set_ready' || product.status === 'delivered' || finalSetImages.length > 0;

            type StepState = 'finished' | 'active' | 'pending';
            let step1State: StepState = 'finished'; // Draft always finished when item exists
            let step2State: StepState = 'pending';
            let step3State: StepState = 'pending';
            let step4State: StepState = 'pending';

            if (isEnhancing) {
              step2State = 'active';
            } else if (hasGptImages || hasNasImages || isReady || product.status === 'enhancing' || product.status === 'nasbridge_processed') {
              step2State = 'finished';
            }

            if (isNasBridgeRunning) {
              step3State = 'active';
            } else if (hasNasImages || isReady || product.status === 'nasbridge_processed') {
              step3State = 'finished';
            }

            if (isReady) {
              step4State = 'finished';
            } else if (step3State === 'finished') {
              step4State = 'active';
            }

            // Global Process Status Summary
            let overallStatusText = 'Stopped / Idle';
            let overallStatusColor = 'bg-slate-100 text-slate-700 border-slate-200';

            if (isEnhancing || isNasBridgeRunning) {
              overallStatusText = 'Process Active';
              overallStatusColor = 'bg-indigo-50 text-indigo-700 border-indigo-200';
            } else if (step4State === 'finished') {
              overallStatusText = 'Process Finished';
              overallStatusColor = 'bg-emerald-50 text-emerald-700 border-emerald-200';
            } else if (step2State === 'finished' || step3State === 'finished') {
              overallStatusText = 'Process Paused / In Progress';
              overallStatusColor = 'bg-amber-50 text-amber-700 border-amber-200';
            }

            return (
              <div className="py-2.5 px-4 bg-slate-50 border border-slate-200/80 rounded-xl shadow-2xs">
                
                {/* Stepper Status Header */}
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                    Pipeline Progress Tracker
                  </span>
                  <div className="flex items-center gap-2">
                    <div className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold flex items-center gap-1.5 border ${overallStatusColor}`}>
                      {(isEnhancing || isNasBridgeRunning) ? (
                        <span className="relative flex h-2 w-2">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-75"></span>
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-indigo-600"></span>
                        </span>
                      ) : step4State === 'finished' ? (
                        <Check className="w-3 h-3 text-emerald-600" />
                      ) : (
                        <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                      )}
                      <span>{overallStatusText}</span>
                    </div>

                    {!(isEnhancing || isNasBridgeRunning) && (
                      <button
                        onClick={handleEnhanceAll}
                        className="px-2.5 py-0.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-md text-[10px] font-bold flex items-center gap-1 shadow-2xs transition-colors"
                        title="Run Pipeline"
                      >
                        <Play className="w-2.5 h-2.5 fill-white" />
                        <span>Run</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Stepper Visual Nodes & Lines (Compact Indigo & Emerald circle style) */}
                <div className="relative flex items-center justify-between max-w-2xl mx-auto py-1">
                  
                  {/* Step 1: Draft */}
                  <div className="flex flex-col items-center relative z-10 text-center w-20 group">
                    <div className="relative">
                      <div className="w-8 h-8 rounded-full bg-indigo-600 text-white flex items-center justify-center shadow-xs ring-1 ring-indigo-200">
                        <FileText className="w-3.5 h-3.5" />
                      </div>
                    </div>
                    <span className="text-[11px] font-bold text-slate-800 mt-1">draft</span>
                  </div>

                  {/* Connecting Line 1 -> 2 */}
                  <div className="flex-1 h-1 mx-1 -mt-3.5 relative">
                    <div className={`h-full rounded-full transition-all ${
                      step2State !== 'pending' ? 'bg-indigo-600' : 'border-t-2 border-dashed border-slate-300 bg-transparent'
                    }`} />
                  </div>

                  {/* Step 2: images analyze & enhance by GPT */}
                  <div className="flex flex-col items-center relative z-10 text-center w-36 group">
                    <div className="relative">
                      {step2State === 'active' && (
                        <span className="absolute -inset-1 rounded-full bg-indigo-500/50 animate-ping opacity-75" />
                      )}
                      <button
                        onClick={handleEnhanceAll}
                        disabled={isEnhancing}
                        className={`w-8 h-8 rounded-full flex items-center justify-center transition-all ${
                          step2State === 'active'
                            ? 'bg-indigo-600 text-white shadow-md ring-2 ring-indigo-500 ring-offset-1 animate-pulse'
                            : step2State === 'finished'
                            ? 'bg-indigo-600 text-white shadow-xs ring-1 ring-indigo-200'
                            : 'bg-white text-slate-400 border border-slate-300 hover:border-indigo-400 hover:text-indigo-600'
                        }`}
                        title="Click to run GPT Image Analyze & Enhance"
                      >
                        <Wand2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <span className="text-[11px] font-bold text-slate-800 mt-1 leading-tight text-center max-w-[120px]">
                      images analyze & enhance by GPT
                    </span>
                  </div>

                  {/* Connecting Line 2 -> 3 */}
                  <div className="flex-1 h-1 mx-1 -mt-3.5 relative">
                    <div className={`h-full rounded-full transition-all ${
                      step3State !== 'pending' ? 'bg-indigo-600' : 'border-t-2 border-dashed border-slate-300 bg-transparent'
                    }`} />
                  </div>

                  {/* Step 3: NAS */}
                  <div className="flex flex-col items-center relative z-10 text-center w-20 group">
                    <div className="relative">
                      {step3State === 'active' && (
                        <span className="absolute -inset-1 rounded-full bg-indigo-500/50 animate-ping opacity-75" />
                      )}
                      <button
                        onClick={handleNasBridge}
                        disabled={isNasBridgeRunning}
                        className={`w-8 h-8 rounded-full flex items-center justify-center transition-all ${
                          step3State === 'active'
                            ? 'bg-indigo-600 text-white shadow-md ring-2 ring-indigo-500 ring-offset-1 animate-pulse'
                            : step3State === 'finished'
                            ? 'bg-indigo-600 text-white shadow-xs ring-1 ring-indigo-200'
                            : 'bg-white text-slate-400 border border-slate-300 hover:border-indigo-400 hover:text-indigo-600'
                        }`}
                        title="Click to run NAS Pipeline"
                      >
                        <Layers className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <span className="text-[11px] font-bold text-slate-800 mt-1">NAS</span>
                  </div>

                  {/* Connecting Line 3 -> 4 */}
                  <div className="flex-1 h-1 mx-1 -mt-3.5 relative">
                    <div className={`h-full rounded-full transition-all ${
                      step4State === 'finished' ? 'bg-emerald-600' : 'border-t-2 border-dashed border-slate-300 bg-transparent'
                    }`} />
                  </div>

                  {/* Step 4: Ready */}
                  <div className="flex flex-col items-center relative z-10 text-center w-20 group">
                    <div className="relative">
                      {step4State === 'active' && (
                        <span className="absolute -inset-1 rounded-full bg-indigo-500/50 animate-ping opacity-75" />
                      )}
                      <button
                        onClick={handleAutoFinalSet}
                        className={`w-8 h-8 rounded-full flex items-center justify-center transition-all ${
                          step4State === 'active'
                            ? 'bg-indigo-600 text-white shadow-md ring-2 ring-indigo-500 ring-offset-1 animate-pulse'
                            : step4State === 'finished'
                            ? 'bg-emerald-600 text-white shadow-xs ring-1 ring-emerald-200'
                            : 'bg-white text-slate-400 border border-slate-300 hover:border-emerald-400 hover:text-emerald-600'
                        }`}
                        title="Click to auto-curate final set & mark ready"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <span className="text-[11px] font-bold text-slate-800 mt-1">ready</span>
                  </div>

                </div>
              </div>
            );
          })()}

          {/* Tab Navigation */}
          <div className="flex border-b border-slate-200 gap-6 text-xs font-medium pt-2">
            <button
              onClick={() => setActiveTab('images')}
              className={`pb-2.5 border-b-2 flex items-center gap-2 transition-colors ${
                activeTab === 'images'
                  ? 'border-indigo-600 text-indigo-700 font-bold'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <ImageIcon className="w-4 h-4" />
              <span>Image Studio & Curation ({product.images.length})</span>
              <span className="ml-1 px-1.5 py-0.2 rounded-full bg-indigo-100 text-indigo-700 text-[10px] font-bold">
                {finalSetImages.length} Final Set
              </span>
            </button>

            <button
              disabled
              className="pb-2.5 border-b-2 border-transparent flex items-center gap-2 opacity-40 cursor-not-allowed text-slate-400"
              title="Disabled for now"
            >
              <Sliders className="w-4 h-4" />
              <span>Product Specs & Colors</span>
              <span className="px-1.5 py-0.2 rounded bg-slate-200 text-slate-600 text-[9px] font-bold uppercase">Disabled</span>
            </button>

            <button
              disabled
              className="pb-2.5 border-b-2 border-transparent flex items-center gap-2 opacity-40 cursor-not-allowed text-slate-400"
              title="Disabled for now"
            >
              <Code className="w-4 h-4" />
              <span>WooCommerce Delivery Payload</span>
              <span className="px-1.5 py-0.2 rounded bg-slate-200 text-slate-600 text-[9px] font-bold uppercase">Disabled</span>
            </button>
          </div>

        </div>
      </div>

      {/* Main Tab Content */}
      <div className="flex-1 p-4 sm:p-6 max-w-6xl w-full mx-auto space-y-6">
        
        {/* TAB 1: IMAGE STUDIO */}
        {activeTab === 'images' && (
          <div className="space-y-6">
            
            {/* Image Curation Filter Bar & Download Toolbar */}
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              
              {/* Category Filter Pills */}
              <div className="flex items-center gap-1 overflow-x-auto text-xs">
                <span className="text-slate-400 font-medium mr-1 flex items-center gap-1">
                  <Filter className="w-3.5 h-3.5" /> View:
                </span>
                
                <button
                  onClick={() => setImageFilter('all')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    imageFilter === 'all'
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  All Images ({product.images.length})
                </button>

                <button
                  onClick={() => setImageFilter('final')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    imageFilter === 'final'
                      ? 'bg-indigo-600 text-white'
                      : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                  }`}
                >
                  ⭐ Final Set ({finalSetImages.length})
                </button>

                <button
                  onClick={() => setImageFilter('raw')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    imageFilter === 'raw'
                      ? 'bg-amber-600 text-white'
                      : 'bg-amber-50 text-amber-700 hover:bg-amber-100'
                  }`}
                >
                  Supplier Raw ({product.images.filter(i => i.source === 'raw_supplier').length})
                </button>

                <button
                  onClick={() => setImageFilter('ai')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    imageFilter === 'ai'
                      ? 'bg-purple-600 text-white'
                      : 'bg-purple-50 text-purple-700 hover:bg-purple-100'
                  }`}
                >
                  GPT created ({product.images.filter(i => i.source === 'gpt_enhanced' || i.source === 'nanobanana').length})
                </button>

                <button
                  onClick={() => setImageFilter('nasbridge')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    imageFilter === 'nasbridge'
                      ? 'bg-blue-600 text-white'
                      : 'bg-blue-50 text-blue-700 hover:bg-blue-100'
                  }`}
                >
                  NAS ({product.images.filter(i => i.source === 'nasbridge').length})
                </button>
              </div>

              {/* Download Buttons */}
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => downloadZipPack(true)}
                  disabled={isZipping || finalSetImages.length === 0}
                  className="px-3 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-md transition-colors flex items-center gap-1.5 disabled:opacity-50"
                  title="Download ZIP package containing only the final set images"
                >
                  {isZipping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  <span>Download Final Set ({finalSetImages.length})</span>
                </button>

                <button
                  onClick={() => downloadZipPack(false)}
                  disabled={isZipping}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md transition-colors flex items-center gap-1.5"
                  title="Download ZIP package containing all product images"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500" />
                  <span>Download All ({product.images.length})</span>
                </button>
              </div>

            </div>

            {/* Image Grid Display */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {filteredImages.map((img, idx) => {
                const isInFinal = img.inFinalSet;
                const isRaw = img.source === 'raw_supplier';
                const fileName = getImageFileName(img, idx);

                return (
                  <div
                    key={img.id}
                    className={`bg-white rounded-xl border transition-all duration-200 overflow-hidden flex flex-col group relative ${
                      isInFinal
                        ? 'border-2 border-indigo-500 ring-4 ring-indigo-50 shadow-md'
                        : 'border border-slate-200 hover:border-slate-300 shadow-2xs'
                    }`}
                  >
                    {/* Top Image Preview Area */}
                    <div className="relative aspect-4/3 bg-slate-100 overflow-hidden">
                      <img
                        src={img.url}
                        alt={fileName}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                      />

                      {/* Source Origin Badge */}
                      <div className="absolute top-3 left-3 z-10">
                        {getSourceBadge(img.source)}
                      </div>

                      {/* Final Set Selection Toggle (Excluded for raw supplier images) */}
                      {!isRaw && (
                        <button
                          onClick={() => handleToggleFinalSet(img.id)}
                          className={`absolute top-3 right-3 z-10 px-2.5 py-1 rounded-full text-xs font-bold flex items-center gap-1.5 transition-all shadow-md ${
                            isInFinal
                              ? 'bg-indigo-600 text-white border border-indigo-400'
                              : 'bg-white/90 text-slate-700 hover:bg-white border border-slate-200 backdrop-blur-xs'
                          }`}
                          title={isInFinal ? "Remove from Final Set" : "Add to Final Set"}
                        >
                          <Star className={`w-3.5 h-3.5 ${isInFinal ? 'fill-white' : 'text-slate-400'}`} />
                          <span>{isInFinal ? 'In Final Set' : 'Select'}</span>
                        </button>
                      )}
                    </div>

                    {/* Image Card Body */}
                    <div className="p-4 space-y-3 flex-1 flex flex-col justify-between bg-white">
                      
                      {/* Image File Name Display */}
                      <div className="bg-slate-50 border border-slate-200/80 p-2.5 rounded-lg space-y-0.5">
                        <span className="text-[10px] font-bold uppercase text-slate-400 tracking-wider block">
                          Image File Name
                        </span>
                        <p className="text-xs font-mono font-medium text-slate-800 break-all leading-tight">
                          {fileName}
                        </p>
                      </div>

                      {/* Single System-Assigned Categorization Tag */}
                      <div className="flex items-center justify-between text-xs pt-0.5">
                        <span className="text-[11px] font-semibold text-slate-500">Categorization Tag:</span>
                        <span className="px-2.5 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider bg-slate-100 text-slate-800 border border-slate-200">
                          {img.tags[0] || 'NAS'}
                        </span>
                      </div>

                      {/* Prompt used notes - displayed ONLY for images improved via custom prompt */}
                      {img.promptUsed && (
                        <div className="text-[11px] bg-slate-50 border border-slate-200/80 p-2 rounded-xl text-slate-600 line-clamp-3">
                          <span className="font-semibold text-slate-700">Prompt: </span>
                          {img.promptUsed}
                        </div>
                      )}

                      {/* Action Toolbar */}
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                        
                        <button
                          onClick={() => onOpenImproveModal(img)}
                          className="text-xs font-semibold text-indigo-700 hover:text-indigo-800 bg-indigo-50 hover:bg-indigo-100/80 px-2.5 py-1.5 rounded-md border border-indigo-200/60 transition-colors flex items-center gap-1.5"
                          title="Improve this image with custom AI prompt"
                        >
                          <Wand2 className="w-3.5 h-3.5" />
                          <span>Improve Image</span>
                        </button>

                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => downloadSingleImage(img.url, fileName)}
                            className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors"
                            title="Download single image"
                          >
                            <Download className="w-4 h-4" />
                          </button>

                          <button
                            onClick={() => handleDeleteImage(img.id)}
                            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                            title="Delete image"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>

                      </div>

                    </div>
                  </div>
                );
              })}
            </div>

          </div>
        )}

        {/* TAB 2: SPECS & METADATA */}
        {activeTab === 'specs' && (
          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-2xs space-y-6">
            
            <div className="border-b border-slate-200 pb-4 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Product Attributes & E-Commerce Specifications
                </h3>
                <p className="text-xs text-slate-500">
                  Manage colors, dimensions, prices, and descriptions before WooCommerce delivery
                </p>
              </div>
            </div>

            {/* Title, Price, Category & SKU */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  E-Commerce Product Title
                </label>
                <input
                  type="text"
                  value={product.title}
                  onChange={(e) => handleMetadataChange('title', e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-teal-500"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  Product SKU
                </label>
                <input
                  type="text"
                  value={product.sku}
                  onChange={(e) => handleMetadataChange('sku', e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-teal-500"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  Regular Price ($)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={product.price}
                  onChange={(e) => handleMetadataChange('price', parseFloat(e.target.value))}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-teal-500"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  Product Category
                </label>
                <input
                  type="text"
                  value={product.category}
                  onChange={(e) => handleMetadataChange('category', e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-teal-500"
                />
              </div>

            </div>

            {/* Colors Swatches Manager */}
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-3">
              <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-2">
                <Palette className="w-4 h-4 text-teal-600" />
                Color Variations & Swatches ({product.colors.length})
              </label>

              {/* Swatch List */}
              <div className="flex flex-wrap gap-2">
                {product.colors.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center gap-2 px-3 py-1.5 bg-white border border-slate-200 rounded-xl shadow-2xs text-xs"
                  >
                    <span
                      className="w-4 h-4 rounded-full border border-slate-300 shrink-0"
                      style={{ backgroundColor: c.hex }}
                    />
                    <span className="font-medium text-slate-800">{c.name}</span>
                    <button
                      onClick={() => handleRemoveColor(c.id)}
                      className="text-slate-400 hover:text-red-500 ml-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              {/* Add New Color */}
              <div className="flex gap-2 items-center pt-2">
                <input
                  type="text"
                  placeholder="Color Name (e.g. Sage Green)"
                  value={newColorName}
                  onChange={(e) => setNewColorName(e.target.value)}
                  className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900"
                />
                <input
                  type="color"
                  value={newColorHex}
                  onChange={(e) => setNewColorHex(e.target.value)}
                  className="w-8 h-8 rounded-lg cursor-pointer border border-slate-200"
                />
                <button
                  onClick={handleAddColor}
                  className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-xl hover:bg-slate-800"
                >
                  Add Color
                </button>
              </div>
            </div>

            {/* Sizes Manager */}
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-3">
              <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-2">
                <Ruler className="w-4 h-4 text-teal-600" />
                Available Sizes ({product.sizes.length})
              </label>

              <div className="flex flex-wrap gap-2">
                {product.sizes.map((sz) => (
                  <span
                    key={sz}
                    className="inline-flex items-center gap-1.5 px-3 py-1 bg-white border border-slate-200 rounded-xl text-xs font-medium text-slate-800"
                  >
                    {sz}
                    <button
                      onClick={() => handleRemoveSize(sz)}
                      className="text-slate-400 hover:text-red-500"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>

              <div className="flex gap-2 pt-1">
                <input
                  type="text"
                  placeholder="Size (e.g. Standard, XL, 175cm)"
                  value={newSizeInput}
                  onChange={(e) => setNewSizeInput(e.target.value)}
                  className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900"
                />
                <button
                  onClick={handleAddSize}
                  className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-xl hover:bg-slate-800"
                >
                  Add Size
                </button>
              </div>
            </div>

            {/* Dimensions & Weight */}
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-3">
              <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider">
                Product Dimensions & Weight
              </label>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Length (cm)</label>
                  <input
                    type="number"
                    value={product.dimensions.lengthCm}
                    onChange={(e) => handleDimensionChange('lengthCm', parseFloat(e.target.value))}
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Width (cm)</label>
                  <input
                    type="number"
                    value={product.dimensions.widthCm}
                    onChange={(e) => handleDimensionChange('widthCm', parseFloat(e.target.value))}
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Height (cm)</label>
                  <input
                    type="number"
                    value={product.dimensions.heightCm}
                    onChange={(e) => handleDimensionChange('heightCm', parseFloat(e.target.value))}
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Weight (kg)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={product.dimensions.weightKg}
                    onChange={(e) => handleDimensionChange('weightKg', parseFloat(e.target.value))}
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900"
                  />
                </div>
              </div>
            </div>

            {/* Descriptions */}
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Short Description
                </label>
                <textarea
                  rows={2}
                  value={product.shortDescription}
                  onChange={(e) => handleMetadataChange('shortDescription', e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-teal-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Full Detailed Description
                </label>
                <textarea
                  rows={4}
                  value={product.description}
                  onChange={(e) => handleMetadataChange('description', e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-teal-500"
                />
              </div>
            </div>

          </div>
        )}

        {/* TAB 3: WOOCOMMERCE DELIVERY & PAYLOAD */}
        {activeTab === 'woocommerce' && (
          <div className="space-y-6">
            
            {/* Delivery Banner & One-Click Trigger */}
            <div className="bg-slate-900 text-white p-6 rounded-xl border border-slate-800 shadow-md space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <span className="text-[10px] font-bold text-indigo-400 uppercase tracking-wider">
                    WooCommerce REST API v3 Integration
                  </span>
                  <h3 className="text-lg font-bold text-white">
                    Ready to Publish Product & Final Curated Set
                  </h3>
                  <p className="text-xs text-slate-300">
                    Will send {finalSetImages.length} final set images, color swatches, dimensions, and product metadata.
                  </p>
                </div>

                <button
                  onClick={handleDeliverToWoo}
                  disabled={isDelivering || finalSetImages.length === 0}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-all shadow-md shrink-0 disabled:opacity-50"
                >
                  {isDelivering ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Delivering to WooCommerce...
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4" />
                      One-Click Deliver Product
                    </>
                  )}
                </button>
              </div>

              {/* Sync Status Banner if Synced */}
              {product.wooSync.status === 'synced' && (
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 text-xs flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                    <span>
                      Successfully Synced to WooCommerce! Product ID: <strong>#{product.wooSync.wooProductId}</strong>
                    </span>
                  </div>
                  {product.wooSync.wooUrl && (
                    <a
                      href={product.wooSync.wooUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-emerald-300 hover:underline flex items-center gap-1 font-medium"
                    >
                      View on Store <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              )}
            </div>

            {/* Final Image Set Grid Preview */}
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                  Selected Final Image Set ({finalSetImages.length} images)
                </h4>
                <button
                  onClick={() => setActiveTab('images')}
                  className="text-xs text-teal-700 hover:underline font-medium"
                >
                  Manage Images in Studio
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-3">
                {finalSetImages.map((img, idx) => (
                  <div key={img.id} className="relative aspect-square rounded-xl bg-slate-100 overflow-hidden border border-slate-200">
                    <img
                      src={img.url}
                      alt={product.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                    <span className="absolute top-1 left-1 bg-slate-900/80 text-white text-[9px] font-bold px-1.5 py-0.5 rounded">
                      #{idx + 1}
                    </span>
                    <span className="absolute bottom-1 right-1 bg-teal-600 text-white text-[9px] font-semibold px-1 py-0.2 rounded capitalize">
                      {img.source.replace('_', ' ')}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Live Interactive JSON Payload Viewer */}
            <div className="bg-slate-900 rounded-2xl border border-slate-800 overflow-hidden shadow-lg space-y-2">
              <div className="p-4 border-b border-slate-800 flex items-center justify-between bg-slate-950">
                <div className="flex items-center gap-2 text-slate-200 text-xs font-mono">
                  <Code className="w-4 h-4 text-teal-400" />
                  <span>WooCommerce REST API Payload JSON (`POST /wp-json/wc/v3/products`)</span>
                </div>
                <span className="text-[10px] text-slate-400 font-mono">Formated REST v3</span>
              </div>

              <div className="p-4 max-h-96 overflow-y-auto font-mono text-[11px] text-teal-300 bg-slate-900/90 leading-relaxed">
                <pre>{JSON.stringify({
                  name: product.title,
                  type: "simple",
                  regular_price: String(product.price),
                  sku: product.sku,
                  description: product.description,
                  short_description: product.shortDescription,
                  categories: [{ name: product.category }],
                  images: finalSetImages.map((img, idx) => ({
                    src: img.url,
                    alt: `${product.title} - ${img.tags.join(', ')}`,
                    name: `${product.title} image ${idx + 1}`,
                  })),
                  attributes: [
                    { name: "Color", options: product.colors.map(c => c.name) },
                    { name: "Size", options: product.sizes }
                  ],
                  dimensions: {
                    length: String(product.dimensions.lengthCm),
                    width: String(product.dimensions.widthCm),
                    height: String(product.dimensions.heightCm),
                  },
                  weight: String(product.dimensions.weightKg),
                  meta_data: [
                    { key: "_nasbridge_processed", value: product.nasbridgeData ? "yes" : "no" },
                    { key: "_supplier_original_title", value: product.originalSupplierTitle },
                  ]
                }, null, 2)}</pre>
              </div>
            </div>

          </div>
        )}

      </div>

      {/* Upload Images Modal */}
      {isUploadModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="p-4 border-b border-slate-200 flex items-center justify-between bg-slate-900 text-white">
              <div className="flex items-center gap-2">
                <Upload className="w-4 h-4 text-teal-400" />
                <h3 className="text-sm font-semibold text-white">Upload Supplier Raw Images</h3>
              </div>
              <button
                onClick={() => setIsUploadModalOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-white/10"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleModalUpload} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Supplier Raw Image URL
                </label>
                <input
                  type="url"
                  placeholder="https://images.unsplash.com/photo-..."
                  value={newImageUrl}
                  onChange={(e) => setNewImageUrl(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-indigo-500"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Categorization Tag
                </label>
                <select
                  value={newImageTag}
                  onChange={(e) => setNewImageTag(e.target.value as ImageTag)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-800 focus:outline-none focus:border-indigo-500"
                >
                  <option value="main product">main product</option>
                  <option value="NAS">NAS</option>
                  <option value="lifestyle">lifestyle</option>
                  <option value="color grid">color grid</option>
                  <option value="size grid">size grid</option>
                  <option value="banner">banner</option>
                </select>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsUploadModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded-xl hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-xl"
                >
                  Upload Image
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </main>
  );
};
