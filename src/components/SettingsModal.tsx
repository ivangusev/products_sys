import React, { useState, useEffect } from 'react';
import {
  X,
  Settings,
  Key,
  Cpu,
  Eye,
  EyeOff,
  CheckCircle2,
  Loader2,
  Image as ImageIcon,
  User,
  Lock,
  Globe,
} from 'lucide-react';

/** What the server is willing to tell the browser. Secrets are never included. */
export interface AppSettings {
  /** Raw stored value - normally "", since the picker's only option is empty. */
  openAiModel: string;
  /** What an empty openAiModel resolves to server-side. Display only. */
  openAiModelEffective: string;
  /** "" = image URL (default), "base64" = inline upload. */
  imageDeliveryMode: string;
  openAiKeySet: boolean;
  /** Last 4 characters of the stored key. */
  openAiKeyHint: string;
  /** Store root, no trailing slash. */
  wpSiteUrl: string;
  /** The WordPress account publishing runs as. Not a secret, so sent in full. */
  wpUsername: string;
  wpAppPasswordSet: boolean;
  /** Last 4 characters of the stored application password. */
  wpAppPasswordHint: string;
}

/** undefined openAiKey / wpAppPassword means "leave the stored secret alone". */
export interface SettingsUpdate {
  openAiModel: string;
  imageDeliveryMode: string;
  openAiKey?: string | null;
  wpSiteUrl?: string;
  wpUsername?: string;
  wpAppPassword?: string | null;
}

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: AppSettings;
  onSave: (update: SettingsUpdate) => Promise<boolean>;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  settings,
  onSave,
}) => {
  const [openAiModel, setOpenAiModel] = useState(settings.openAiModel ?? '');
  const [imageDeliveryMode, setImageDeliveryMode] = useState(settings.imageDeliveryMode ?? '');
  const [newApiKey, setNewApiKey] = useState('');
  // Only true once the user chooses to replace an existing key - the stored value
  // is never sent to the browser, so there is nothing to prefill.
  const [isEditingKey, setIsEditingKey] = useState(!settings.openAiKeySet);
  const [showApiKey, setShowApiKey] = useState(false);
  // The WordPress username is not a secret, so it round-trips and prefills.
  // The application password follows the same write-only path as the API key.
  const [wpSiteUrl, setWpSiteUrl] = useState(settings.wpSiteUrl ?? '');
  const [wpUsername, setWpUsername] = useState(settings.wpUsername ?? '');
  const [newWpPassword, setNewWpPassword] = useState('');
  const [isEditingWpPassword, setIsEditingWpPassword] = useState(!settings.wpAppPasswordSet);
  const [showWpPassword, setShowWpPassword] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Re-sync whenever the modal is reopened, so it reflects what the server has.
  useEffect(() => {
    if (isOpen) {
      setOpenAiModel(settings.openAiModel ?? '');
      setImageDeliveryMode(settings.imageDeliveryMode ?? '');
      setNewApiKey('');
      setIsEditingKey(!settings.openAiKeySet);
      setShowApiKey(false);
      setWpSiteUrl(settings.wpSiteUrl ?? '');
      setWpUsername(settings.wpUsername ?? '');
      setNewWpPassword('');
      setIsEditingWpPassword(!settings.wpAppPasswordSet);
      setShowWpPassword(false);
      setErrorMsg(null);
    }
  }, [isOpen, settings]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setErrorMsg(null);

    // Omitting a secret entirely leaves the stored value untouched.
    const update: SettingsUpdate = { openAiModel, imageDeliveryMode, wpSiteUrl, wpUsername };
    if (isEditingKey && newApiKey.trim()) {
      update.openAiKey = newApiKey.trim();
    }
    if (isEditingWpPassword && newWpPassword.trim()) {
      update.wpAppPassword = newWpPassword.trim();
    }

    const ok = await onSave(update);
    setIsSaving(false);

    if (!ok) {
      setErrorMsg('Could not save settings. Check the server logs and try again.');
      return;
    }

    setSavedSuccess(true);
    setTimeout(() => {
      setSavedSuccess(false);
      onClose();
    }, 600);
  };

  const handleClearKey = async () => {
    setIsSaving(true);
    setErrorMsg(null);
    const ok = await onSave({ openAiModel, imageDeliveryMode, wpSiteUrl, wpUsername, openAiKey: null });
    setIsSaving(false);
    if (ok) {
      setNewApiKey('');
      setIsEditingKey(true);
    } else {
      setErrorMsg('Could not clear the key.');
    }
  };

  const handleClearWpPassword = async () => {
    setIsSaving(true);
    setErrorMsg(null);
    const ok = await onSave({
      openAiModel,
      imageDeliveryMode,
      wpSiteUrl,
      wpUsername,
      wpAppPassword: null,
    });
    setIsSaving(false);
    if (ok) {
      setNewWpPassword('');
      setIsEditingWpPassword(true);
    } else {
      setErrorMsg('Could not clear the application password.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      {/* Capped and scrollable: the form is now long enough to overrun a short
          viewport, and the header has to stay put while the body scrolls. */}
      <div className="bg-white rounded-2xl max-w-md w-full max-h-[90vh] shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-200 flex flex-col">
        
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-slate-200 flex items-center justify-between bg-slate-900 text-white shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 flex items-center justify-center">
              <Settings className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">System Settings</h3>
              <p className="text-xs text-slate-300">
                Configure OpenAI, AI model options and WordPress credentials
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body Form */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
          
          <div className="space-y-4">
            
            {/* OpenAI API Key */}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1 flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <Key className="w-3.5 h-3.5 text-slate-500" />
                  OpenAI API Key
                </span>
                <span className="text-[10px] text-slate-400 font-mono">sk-proj-...</span>
              </label>

              {!isEditingKey ? (
                <div className="flex items-center gap-2">
                  <div className="flex-1 px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-500 font-mono flex items-center gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    <span>{'•'.repeat(16)}{settings.openAiKeyHint}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsEditingKey(true)}
                    className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors shrink-0"
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    onClick={handleClearKey}
                    disabled={isSaving}
                    className="px-3 py-2 text-xs font-medium text-red-600 bg-white border border-slate-200 rounded-xl hover:bg-red-50 disabled:opacity-50 transition-colors shrink-0"
                  >
                    Clear
                  </button>
                </div>
              ) : (
                <div className="relative">
                  <input
                    type={showApiKey ? 'text' : 'password'}
                    value={newApiKey}
                    onChange={(e) => setNewApiKey(e.target.value)}
                    placeholder="Enter sk-proj-... key"
                    autoComplete="off"
                    className="w-full pl-3 pr-9 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-900 font-mono focus:outline-none focus:border-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowApiKey(!showApiKey)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              )}

              <p className="text-[11px] text-slate-400 mt-1">
                Stored in the database and used server-side. It is never sent back to
                the browser, so it cannot be read here once saved.
              </p>
            </div>

            {/* OpenAI Model Selection */}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1 flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-slate-500" />
                AI Model Selection
              </label>
              {/* The single option deliberately has an empty value: the model is
                  left unset in the database and resolved server-side, so the
                  effective model can change without a data migration. */}
              <select
                value={openAiModel}
                onChange={(e) => setOpenAiModel(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-900 font-medium focus:outline-none focus:border-indigo-500"
              >
                <option value="">Gpt 5</option>
              </select>
              <p className="text-[11px] text-slate-400 mt-1">
                Primary vision &amp; language model for image processing and product titling.
                {settings.openAiModelEffective && (
                  <> Currently resolves to <span className="font-mono">{settings.openAiModelEffective}</span>.</>
                )}
              </p>
            </div>

            {/* Image Delivery Mode */}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1 flex items-center gap-1.5">
                <ImageIcon className="w-3.5 h-3.5 text-slate-500" />
                Image delivery mode
              </label>
              <select
                value={imageDeliveryMode}
                onChange={(e) => setImageDeliveryMode(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-900 font-medium focus:outline-none focus:border-indigo-500"
              >
                <option value="">Image URL (default)</option>
                <option value="base64">Base64 (inline upload)</option>
              </select>
              <p className="text-[11px] text-slate-400 mt-1">
                {imageDeliveryMode === 'base64' ? (
                  <>
                    Image bytes are sent inline. Works on localhost with no public host,
                    but is capped at 8MB per image.
                  </>
                ) : (
                  <>
                    OpenAI fetches the image from <span className="font-mono">APP_URL</span>/uploads,
                    so that address must be reachable from the public internet. On localhost
                    use Base64 instead.
                  </>
                )}
              </p>
            </div>

            {/* WordPress Application Password - the AdminShop account the store
                publishes through. WordPress's REST API takes these over Basic
                auth; the account's own login password is not accepted. */}
            <div className="pt-4 border-t border-slate-200 space-y-3">
              <div>
                <h4 className="text-xs font-semibold text-slate-800">
                  WordPress Store
                </h4>
                <p className="text-[11px] text-slate-400">
                  Where products are published, and the AdminShop account they are
                  published as. Generate the password under Users &rarr; Profile &rarr;
                  Application Passwords in WordPress.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1 flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-slate-500" />
                  Site URL
                </label>
                <input
                  type="url"
                  value={wpSiteUrl}
                  onChange={(e) => setWpSiteUrl(e.target.value)}
                  placeholder="https://shop.example.com"
                  autoComplete="off"
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-indigo-500"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  The store's root address, not a path - the REST endpoints are appended
                  to it.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1 flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-slate-500" />
                  Username
                </label>
                <input
                  type="text"
                  value={wpUsername}
                  onChange={(e) => setWpUsername(e.target.value)}
                  placeholder="AdminShop"
                  autoComplete="off"
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-slate-500" />
                    Application Password
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono">xxxx xxxx xxxx xxxx xxxx xxxx</span>
                </label>

                {!isEditingWpPassword ? (
                  <div className="flex items-center gap-2">
                    <div className="flex-1 px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-500 font-mono flex items-center gap-2">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      <span>{'•'.repeat(16)}{settings.wpAppPasswordHint}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsEditingWpPassword(true)}
                      className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors shrink-0"
                    >
                      Replace
                    </button>
                    <button
                      type="button"
                      onClick={handleClearWpPassword}
                      disabled={isSaving}
                      className="px-3 py-2 text-xs font-medium text-red-600 bg-white border border-slate-200 rounded-xl hover:bg-red-50 disabled:opacity-50 transition-colors shrink-0"
                    >
                      Clear
                    </button>
                  </div>
                ) : (
                  <div className="relative">
                    <input
                      type={showWpPassword ? 'text' : 'password'}
                      value={newWpPassword}
                      onChange={(e) => setNewWpPassword(e.target.value)}
                      placeholder="Paste the generated password"
                      autoComplete="off"
                      className="w-full pl-3 pr-9 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-900 font-mono focus:outline-none focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowWpPassword(!showWpPassword)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    >
                      {showWpPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                )}

                <p className="text-[11px] text-slate-400 mt-1">
                  Paste it with or without the spaces - they are stripped before it is
                  stored. Like the API key it is kept server-side and never sent back
                  to the browser.
                </p>
              </div>
            </div>

          </div>

          {errorMsg && (
            <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl">
              {errorMsg}
            </div>
          )}

          {savedSuccess && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-xl flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>Settings saved successfully!</span>
            </div>
          )}

          {/* Modal Footer */}
          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 disabled:opacity-50 transition-colors"
            >
              Cancel
            </button>

            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-xl transition-colors shadow-xs flex items-center gap-2"
            >
              {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Save Settings
            </button>
          </div>

        </form>
      </div>
    </div>
  );
};
