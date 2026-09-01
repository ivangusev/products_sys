import React, { useState, useEffect, useCallback } from 'react';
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
  Plus,
  Store,
  Star,
  Pencil,
  Trash2,
  Plug,
  AlertCircle,
  Power,
} from 'lucide-react';
import { WpSite } from '../types';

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
}

/** undefined openAiKey means "leave the stored secret alone". */
export interface SettingsUpdate {
  openAiModel: string;
  imageDeliveryMode: string;
  openAiKey?: string | null;
}

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: AppSettings;
  onSave: (update: SettingsUpdate) => Promise<boolean>;
  /** The configured stores, owned by App so the deliver dropdown sees them too.
   *  Empty until the list has been fetched, never undefined. */
  sites?: WpSite[];
  /** Handed the server's fresh list after every store change made here. */
  onSitesChange: (sites: WpSite[]) => void;
}

type TabId = 'general' | 'woocommerce';

// ---------------------------------------------------------------------------
// Store form
// ---------------------------------------------------------------------------

/** Null site = adding a new store; a site = editing that one. */
interface StoreFormProps {
  site: WpSite | null;
  onCancel: () => void;
  onSaved: (sites: WpSite[]) => void;
}

const StoreForm: React.FC<StoreFormProps> = ({ site, onCancel, onSaved }) => {
  const [name, setName] = useState(site?.name ?? '');
  const [siteUrl, setSiteUrl] = useState(site?.siteUrl ?? '');
  const [username, setUsername] = useState(site?.username ?? '');
  const [password, setPassword] = useState('');
  // A stored password is never sent to the browser, so there is nothing to
  // prefill - the field only opens when the user chooses to replace it.
  const [isEditingPassword, setIsEditingPassword] = useState(!site?.appPasswordSet);
  const [showPassword, setShowPassword] = useState(false);
  const [isDefault, setIsDefault] = useState(site?.isDefault ?? false);
  // On by default, which is what every store did before the setting existed.
  const [sendAcf, setSendAcf] = useState(site?.sendAcf ?? true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setError(null);

    const body: Record<string, unknown> = { name, siteUrl, username };
    // Omitted entirely unless it is actually being set, which is what leaves the
    // stored one alone on a rename.
    if (isEditingPassword && password.trim()) body.appPassword = password.trim();
    body.sendAcf = sendAcf;
    // Only ever sent as true: the default moves by promoting another store.
    if (isDefault && !site?.isDefault) body.isDefault = true;

    try {
      const res = await fetch(site ? `/api/wp-sites/${site.id}` : '/api/wp-sites', {
        method: site ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!data.success) {
        setError(data.error || 'Could not save the store.');
        setIsSaving(false);
        return;
      }
      onSaved(data.sites as WpSite[]);
    } catch {
      setError('Could not reach the server.');
      setIsSaving(false);
    }
  };

  const inputClass =
    'w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-indigo-500';

  return (
    <form
      onSubmit={handleSubmit}
      className="p-4 rounded-xl border border-indigo-200 bg-indigo-50/40 space-y-3"
    >
      <h5 className="text-xs font-semibold text-slate-800">
        {site ? `Edit ${site.name}` : 'Add a WooCommerce store'}
      </h5>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1 flex items-center gap-1.5">
            <Store className="w-3.5 h-3.5 text-slate-500" />
            Name
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Leave empty to use the hostname"
            autoComplete="off"
            className={inputClass}
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1 flex items-center gap-1.5">
            <Globe className="w-3.5 h-3.5 text-slate-500" />
            Site URL
          </label>
          <input
            type="url"
            value={siteUrl}
            onChange={(e) => setSiteUrl(e.target.value)}
            placeholder="https://shop.example.com"
            autoComplete="off"
            required
            className={inputClass}
          />
        </div>
      </div>

      <div>
        <label className="block text-xs font-medium text-slate-700 mb-1 flex items-center gap-1.5">
          <User className="w-3.5 h-3.5 text-slate-500" />
          Username
        </label>
        <input
          type="text"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="AdminShop"
          autoComplete="off"
          className={inputClass}
        />
      </div>

      <div>
        <label className="block text-xs font-medium text-slate-700 mb-1 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-slate-500" />
            Application Password
          </span>
          <span className="text-[10px] text-slate-400 font-mono">
            xxxx xxxx xxxx xxxx xxxx xxxx
          </span>
        </label>

        {!isEditingPassword ? (
          <div className="flex items-center gap-2">
            <div className="flex-1 px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl text-slate-500 font-mono flex items-center gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span>
                {'•'.repeat(16)}
                {site?.appPasswordHint}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setIsEditingPassword(true)}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors shrink-0"
            >
              Replace
            </button>
          </div>
        ) : (
          <div className="relative">
            <input
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Paste the generated password"
              autoComplete="off"
              className={`${inputClass} pr-9 font-mono`}
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        )}

        <p className="text-[11px] text-slate-400 mt-1">
          Generate it under Users &rarr; Profile &rarr; Application Passwords in that
          WordPress. Spaces are stripped before it is stored, and like the API key it is
          kept server-side and never sent back to the browser.
        </p>
      </div>

      <label className="flex items-start gap-2 text-xs text-slate-700">
        <input
          type="checkbox"
          checked={sendAcf}
          onChange={(e) => setSendAcf(e.target.checked)}
          className="rounded border-slate-300 mt-0.5"
        />
        <span>
          Send ACF custom fields
          <span className="block text-[11px] text-slate-400">
            The NAS banner and the video shortcode ride along as custom fields. Turn this
            off for a store whose theme has no such fields - it would ignore them, and the
            product still gets its name and full gallery.
          </span>
        </span>
      </label>

      <label className="flex items-center gap-2 text-xs text-slate-700">
        <input
          type="checkbox"
          checked={isDefault}
          onChange={(e) => setIsDefault(e.target.checked)}
          disabled={site?.isDefault}
          className="rounded border-slate-300"
        />
        <span>
          Default store
          <span className="text-slate-400">
            {' '}
            &mdash; preselected for products that have not been delivered yet
          </span>
        </span>
      </label>

      {error && (
        <div className="p-2.5 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl">
          {error}
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={isSaving}
          className="px-3 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 disabled:opacity-50 transition-colors"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={isSaving}
          className="px-4 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-xl transition-colors flex items-center gap-2"
        >
          {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {site ? 'Save store' : 'Add store'}
        </button>
      </div>
    </form>
  );
};

// ---------------------------------------------------------------------------
// Store list
// ---------------------------------------------------------------------------

interface StoreListProps {
  sites: WpSite[];
  onSitesChange: (sites: WpSite[]) => void;
}

/** Result of the last connection test, per store id. */
type TestState = Record<number, { ok: boolean; message: string } | 'running'>;

const StoreList: React.FC<StoreListProps> = ({ sites, onSitesChange }) => {
  // null = nothing open, 'new' = the add form, a number = editing that store.
  const [editing, setEditing] = useState<'new' | number | null>(null);
  const [tests, setTests] = useState<TestState>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Deleting a store is one click away from throwing credentials away, so it
  // takes a second click on the same row.
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);

  const patch = useCallback(
    async (id: number, body: Record<string, unknown>) => {
      setBusyId(id);
      setError(null);
      try {
        const res = await fetch(`/api/wp-sites/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (data.success) onSitesChange(data.sites as WpSite[]);
        else setError(data.error || 'Could not update the store.');
      } catch {
        setError('Could not reach the server.');
      } finally {
        setBusyId(null);
      }
    },
    [onSitesChange]
  );

  const remove = async (id: number) => {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/wp-sites/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        onSitesChange(data.sites as WpSite[]);
        setConfirmDelete(null);
      } else {
        setError(data.error || 'Could not delete the store.');
      }
    } catch {
      setError('Could not reach the server.');
    } finally {
      setBusyId(null);
    }
  };

  const test = async (id: number) => {
    setTests((prev) => ({ ...prev, [id]: 'running' }));
    try {
      const res = await fetch(`/api/wp-sites/${id}/test`, { method: 'POST' });
      const data = await res.json();
      setTests((prev) => ({
        ...prev,
        [id]: data.test ?? { ok: false, message: data.error || 'The test failed.' },
      }));
    } catch {
      setTests((prev) => ({
        ...prev,
        [id]: { ok: false, message: 'Could not reach the server to run the test.' },
      }));
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-xs font-semibold text-slate-800">WooCommerce stores</h4>
          <p className="text-[11px] text-slate-400">
            Every store products can be delivered to. The one marked default is
            preselected on the deliver button.
          </p>
        </div>
        {editing !== 'new' && (
          <button
            type="button"
            onClick={() => setEditing('new')}
            className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-xl transition-colors flex items-center gap-1.5 shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            Add store
          </button>
        )}
      </div>

      {error && (
        <div className="p-2.5 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl">
          {error}
        </div>
      )}

      {editing === 'new' && (
        <StoreForm
          site={null}
          onCancel={() => setEditing(null)}
          onSaved={(next) => {
            onSitesChange(next);
            setEditing(null);
          }}
        />
      )}

      {sites.length === 0 && editing !== 'new' && (
        <div className="p-6 rounded-xl border border-dashed border-slate-300 text-center space-y-1">
          <Store className="w-6 h-6 text-slate-300 mx-auto" />
          <p className="text-xs text-slate-500">No stores yet.</p>
          <p className="text-[11px] text-slate-400">
            Add one to be able to deliver products.
          </p>
        </div>
      )}

      <div className="space-y-2">
        {sites.map((site) =>
          editing === site.id ? (
            <StoreForm
              key={site.id}
              site={site}
              onCancel={() => setEditing(null)}
              onSaved={(next) => {
                onSitesChange(next);
                setEditing(null);
              }}
            />
          ) : (
            <div
              key={site.id}
              className={`p-3 rounded-xl border ${
                site.isEnabled ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={`text-xs font-semibold ${
                        site.isEnabled ? 'text-slate-900' : 'text-slate-400'
                      }`}
                    >
                      {site.name}
                    </span>
                    {site.isDefault && (
                      <span className="px-1.5 py-0.5 rounded-md bg-indigo-50 border border-indigo-200 text-indigo-700 text-[10px] font-semibold flex items-center gap-1">
                        <Star className="w-2.5 h-2.5 fill-indigo-500 text-indigo-500" />
                        Default
                      </span>
                    )}
                    {!site.isEnabled && (
                      <span className="px-1.5 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-500 text-[10px] font-semibold">
                        Disabled
                      </span>
                    )}
                    {!site.appPasswordSet && (
                      <span className="px-1.5 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-700 text-[10px] font-semibold">
                        No password
                      </span>
                    )}
                    {!site.sendAcf && (
                      <span
                        className="px-1.5 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-500 text-[10px] font-semibold"
                        title="The banner and video custom fields are not sent to this store"
                      >
                        No ACF
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 truncate font-mono">{site.siteUrl}</p>
                  <p className="text-[11px] text-slate-400 truncate">
                    {site.username || <span className="text-amber-600">no username</span>}
                    {site.appPasswordSet && (
                      <span className="font-mono">
                        {' '}
                        · {'•'.repeat(8)}
                        {site.appPasswordHint}
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => test(site.id)}
                    disabled={tests[site.id] === 'running'}
                    title="Test the connection - reads only, publishes nothing"
                    className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-50 transition-colors"
                  >
                    {tests[site.id] === 'running' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Plug className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {!site.isDefault && site.isEnabled && (
                    <button
                      type="button"
                      onClick={() => patch(site.id, { isDefault: true })}
                      disabled={busyId === site.id}
                      title="Make this the default store"
                      className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 disabled:opacity-50 transition-colors"
                    >
                      <Star className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => patch(site.id, { isEnabled: !site.isEnabled })}
                    disabled={busyId === site.id}
                    title={site.isEnabled ? 'Disable this store' : 'Enable this store'}
                    className={`p-1.5 rounded-lg hover:bg-slate-100 disabled:opacity-50 transition-colors ${
                      site.isEnabled
                        ? 'text-emerald-600 hover:text-emerald-700'
                        : 'text-slate-400 hover:text-slate-600'
                    }`}
                  >
                    <Power className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditing(site.id)}
                    title="Edit this store"
                    className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      confirmDelete === site.id ? remove(site.id) : setConfirmDelete(site.id)
                    }
                    onBlur={() => setConfirmDelete((id) => (id === site.id ? null : id))}
                    disabled={busyId === site.id}
                    title="Delete this store"
                    className={`p-1.5 rounded-lg transition-colors disabled:opacity-50 ${
                      confirmDelete === site.id
                        ? 'text-white bg-red-600 hover:bg-red-500'
                        : 'text-slate-500 hover:text-red-600 hover:bg-red-50'
                    }`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {confirmDelete === site.id && (
                <p className="mt-2 text-[11px] text-red-600">
                  Click again to delete. Products already delivered there keep their
                  history, and nothing at the store itself is touched.
                </p>
              )}

              {tests[site.id] && tests[site.id] !== 'running' && (
                <div
                  className={`mt-2 p-2 rounded-lg text-[11px] flex items-start gap-1.5 ${
                    (tests[site.id] as { ok: boolean }).ok
                      ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                      : 'bg-red-50 border border-red-200 text-red-700'
                  }`}
                >
                  {(tests[site.id] as { ok: boolean }).ok ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-px" />
                  ) : (
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-px" />
                  )}
                  <span>{(tests[site.id] as { message: string }).message}</span>
                </div>
              )}
            </div>
          )
        )}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  settings,
  onSave,
  sites = [],
  onSitesChange,
}) => {
  const [activeTab, setActiveTab] = useState<TabId>('general');
  const [openAiModel, setOpenAiModel] = useState(settings.openAiModel ?? '');
  const [imageDeliveryMode, setImageDeliveryMode] = useState(settings.imageDeliveryMode ?? '');
  const [newApiKey, setNewApiKey] = useState('');
  // Only true once the user chooses to replace an existing key - the stored value
  // is never sent to the browser, so there is nothing to prefill.
  const [isEditingKey, setIsEditingKey] = useState(!settings.openAiKeySet);
  const [showApiKey, setShowApiKey] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Re-sync whenever the modal is reopened, so it reflects what the server has.
  useEffect(() => {
    if (isOpen) {
      setActiveTab('general');
      setOpenAiModel(settings.openAiModel ?? '');
      setImageDeliveryMode(settings.imageDeliveryMode ?? '');
      setNewApiKey('');
      setIsEditingKey(!settings.openAiKeySet);
      setShowApiKey(false);
      setErrorMsg(null);
    }
  }, [isOpen, settings]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setErrorMsg(null);

    // Omitting the key entirely leaves the stored value untouched.
    const update: SettingsUpdate = { openAiModel, imageDeliveryMode };
    if (isEditingKey && newApiKey.trim()) {
      update.openAiKey = newApiKey.trim();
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
    const ok = await onSave({ openAiModel, imageDeliveryMode, openAiKey: null });
    setIsSaving(false);
    if (ok) {
      setNewApiKey('');
      setIsEditingKey(true);
    } else {
      setErrorMsg('Could not clear the key.');
    }
  };

  const tabClass = (tab: TabId) =>
    `px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors ${
      activeTab === tab
        ? 'border-indigo-500 text-slate-900'
        : 'border-transparent text-slate-500 hover:text-slate-800'
    }`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      {/* Capped and scrollable: the form is long enough to overrun a short
          viewport, and the header has to stay put while the body scrolls. */}
      <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-200 flex flex-col">

        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-slate-200 flex items-center justify-between bg-slate-900 text-white shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 flex items-center justify-center">
              <Settings className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">System Settings</h3>
              <p className="text-xs text-slate-300">
                OpenAI and AI model options, and the WooCommerce stores products go to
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

        {/* Tabs */}
        <div className="flex items-center gap-1 px-4 border-b border-slate-200 bg-slate-50 shrink-0">
          <button type="button" onClick={() => setActiveTab('general')} className={tabClass('general')}>
            General
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('woocommerce')}
            className={tabClass('woocommerce')}
          >
            WooCommerce
            <span className="ml-1.5 px-1.5 py-0.5 rounded-md bg-slate-200 text-slate-600 text-[10px]">
              {sites.length}
            </span>
          </button>
        </div>

        {/* GENERAL - one form with its own save button */}
        {activeTab === 'general' && (
          <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">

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
        )}

        {/* WOOCOMMERCE - each store saves on its own, so no shared save button */}
        {activeTab === 'woocommerce' && (
          <div className="p-5 overflow-y-auto space-y-4">
            <StoreList sites={sites} onSitesChange={onSitesChange} />

            <div className="pt-3 border-t border-slate-200 flex items-center justify-between gap-3">
              <p className="text-[11px] text-slate-400">
                Changes to a store are saved as you make them.
              </p>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
