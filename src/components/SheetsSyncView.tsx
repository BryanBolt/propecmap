import React, { useState, useEffect } from 'react';
import {
  FileSpreadsheet,
  UploadCloud,
  DownloadCloud,
  ExternalLink,
  Plus,
  Link2,
  Loader2,
  CheckCircle2,
  ShieldAlert,
  RefreshCw,
} from 'lucide-react';
import { BusinessProfile, Prospect, SendLog, WorkspaceSetting } from '../types';
import { getAccessToken } from '../lib/firebase';
import {
  createSyncedSpreadsheet,
  extractSpreadsheetIdFromInput,
  inspectSpreadsheet,
  listAppSpreadsheets,
  pullProspectsFromSheet,
  pushProspectsToSheet,
  SheetParsedRow,
} from '../lib/googleApis';
import {
  createManualOrSheetProspect,
  saveWorkspaceSetting,
  updateProspectEnrichmentOrProfile,
} from '../lib/firestoreStore';
import { ConfirmModal } from './ConfirmModal';

interface SheetsSyncViewProps {
  userId: string;
  needsWorkspaceAuth: boolean;
  onRequestGoogleAuth: () => void;
  prospects: Prospect[];
  sendLogs: SendLog[];
  settings: WorkspaceSetting | null;
  businessProfile?: BusinessProfile;
}

export const SheetsSyncView: React.FC<SheetsSyncViewProps> = ({
  userId,
  needsWorkspaceAuth,
  onRequestGoogleAuth,
  prospects,
  sendLogs,
  settings,
  businessProfile,
}) => {
  const [sheetInput, setSheetInput] = useState(settings?.spreadsheetId || '');
  const [newSheetTitle, setNewSheetTitle] = useState('ProspecMap — CRM & Prospection');
  const [availableTabs, setAvailableTabs] = useState<string[]>(
    settings?.sheetTabName ? [settings.sheetTabName] : []
  );
  const [selectedTab, setSelectedTab] = useState(settings?.sheetTabName || 'Prospects');
  const [driveFiles, setDriveFiles] = useState<
    Array<{ id: string; name: string; modifiedTime: string; webViewLink: string }>
  >([]);

  const [isLoading, setIsLoading] = useState(false);
  const [pullPreview, setPullPreview] = useState<{
    rows: SheetParsedRow[];
    toCreate: SheetParsedRow[];
    toUpdate: Array<{ existing: Prospect; incoming: SheetParsedRow }>;
  } | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [confirmMode, setConfirmMode] = useState<'create' | 'push' | 'pull' | null>(null);

  useEffect(() => {
    if (settings?.spreadsheetId && !sheetInput) {
      setSheetInput(settings.spreadsheetId);
    }
    if (settings?.sheetTabName) {
      setSelectedTab(settings.sheetTabName);
    }
  }, [settings, sheetInput]);

  const loadDriveSheets = async () => {
    const token = await getAccessToken();
    if (!token) {
      onRequestGoogleAuth();
      return;
    }
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const files = await listAppSpreadsheets(token);
      setDriveFiles(files);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur Drive API.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleConnectExisting = async (idOverride?: string) => {
    const token = await getAccessToken();
    if (!token) {
      onRequestGoogleAuth();
      return;
    }
    const targetId = extractSpreadsheetIdFromInput(idOverride || sheetInput);
    if (!targetId) return;

    setIsLoading(true);
    setErrorMsg(null);
    setFeedback(null);

    try {
      const meta = await inspectSpreadsheet(token, targetId);
      setAvailableTabs(meta.tabs);
      const defaultTab = meta.tabs.includes('Prospects') ? 'Prospects' : meta.tabs[0] || 'Prospects';
      setSelectedTab(defaultTab);
      setSheetInput(meta.spreadsheetId);

      await saveWorkspaceSetting(userId, settings, {
        spreadsheetId: meta.spreadsheetId,
        spreadsheetTitle: meta.title,
        spreadsheetUrl: meta.url,
        sheetTabName: defaultTab,
      });
      setFeedback(`Feuille « ${meta.title} » connectée (${meta.tabs.length} onglet(s)).`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Impossible d’ouvrir cette feuille Google Sheets.');
    } finally {
      setIsLoading(false);
    }
  };

  const executeCreateSheet = async () => {
    setConfirmMode(null);
    const token = await getAccessToken();
    if (!token) {
      onRequestGoogleAuth();
      return;
    }
    setIsLoading(true);
    setErrorMsg(null);
    setFeedback(null);

    try {
      const created = await createSyncedSpreadsheet(
        token,
        newSheetTitle.trim() || 'ProspecMap — CRM'
      );
      setAvailableTabs(['Prospects', 'Journal_Envois']);
      setSelectedTab('Prospects');
      setSheetInput(created.spreadsheetId);

      await saveWorkspaceSetting(userId, settings, {
        spreadsheetId: created.spreadsheetId,
        spreadsheetTitle: created.title,
        spreadsheetUrl: created.url,
        sheetTabName: 'Prospects',
      });

      // Immediately push current prospects to the newly created sheet
      if (prospects.length > 0) {
        await pushProspectsToSheet(
          token,
          created.spreadsheetId,
          'Prospects',
          prospects,
          sendLogs
        );
        await saveWorkspaceSetting(userId, settings, {
          spreadsheetId: created.spreadsheetId,
          spreadsheetTitle: created.title,
          spreadsheetUrl: created.url,
          sheetTabName: 'Prospects',
          lastSyncAt: new Date().toISOString(),
          lastSyncDirection: 'push',
        });
      }

      setFeedback(`Feuille « ${created.title} » créée et initialisée avec ${prospects.length} prospect(s).`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur de création Google Sheets.');
    } finally {
      setIsLoading(false);
    }
  };

  const executePushToSheet = async () => {
    setConfirmMode(null);
    const token = await getAccessToken();
    if (!token) {
      onRequestGoogleAuth();
      return;
    }
    const targetId = settings?.spreadsheetId || extractSpreadsheetIdFromInput(sheetInput);
    if (!targetId) return;

    setIsLoading(true);
    setErrorMsg(null);
    setFeedback(null);

    try {
      const { rowsWritten } = await pushProspectsToSheet(
        token,
        targetId,
        selectedTab,
        prospects,
        sendLogs
      );
      await saveWorkspaceSetting(userId, settings, {
        sheetTabName: selectedTab,
        lastSyncAt: new Date().toISOString(),
        lastSyncDirection: 'push',
      });
      setFeedback(`Synchronisation vers Google Sheets réussie : ${rowsWritten} ligne(s) écrites.`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur lors du push Google Sheets.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleAnalyzePull = async () => {
    const token = await getAccessToken();
    if (!token) {
      onRequestGoogleAuth();
      return;
    }
    const targetId = settings?.spreadsheetId || extractSpreadsheetIdFromInput(sheetInput);
    if (!targetId) return;

    setIsLoading(true);
    setErrorMsg(null);
    setFeedback(null);

    try {
      const rows = await pullProspectsFromSheet(token, targetId, selectedTab);
      const byId: Record<string, Prospect> = {};
      for (const p of prospects) byId[p.id] = p;

      const toCreate: SheetParsedRow[] = [];
      const toUpdate: Array<{ existing: Prospect; incoming: SheetParsedRow }> = [];

      for (const row of rows) {
        const match =
          (row.id && byId[row.id]) ||
          prospects.find(
            (p) => p.companyName.toLowerCase() === row.companyName.toLowerCase()
          );

        if (!match) {
          toCreate.push(row);
        } else if (match.status !== 'desinscrit') {
          const changed =
            match.email !== row.email ||
            match.phone !== row.phone ||
            match.whatsapp !== row.whatsapp ||
            match.linkedin !== row.linkedin ||
            match.instagram !== row.instagram ||
            match.facebook !== row.facebook ||
            match.website !== row.website ||
            match.status !== row.status ||
            match.notes !== row.notes ||
            match.city !== row.city;

          if (changed) {
            toUpdate.push({ existing: match, incoming: row });
          }
        }
      }

      setPullPreview({ rows, toCreate, toUpdate });
      if (toCreate.length === 0 && toUpdate.length === 0) {
        setFeedback(`Feuille analysée (${rows.length} ligne(s)) : tout est déjà à jour.`);
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur lors de la lecture du Google Sheet.');
    } finally {
      setIsLoading(false);
    }
  };

  const executeApplyPull = async () => {
    setConfirmMode(null);
    if (!pullPreview) return;
    setIsLoading(true);
    setErrorMsg(null);

    try {
      for (const row of pullPreview.toCreate) {
        await createManualOrSheetProspect(
          userId,
          {
            id: row.id || undefined,
            companyName: row.companyName,
            category: row.category || 'Entreprise',
            city: row.city,
            address: row.address,
            phone: row.phone,
            email: row.email,
            whatsapp: row.whatsapp,
            linkedin: row.linkedin,
            instagram: row.instagram,
            facebook: row.facebook,
            website: row.website,
            rating: row.rating,
            status: row.status,
            notes: row.notes,
            source: 'google_sheets',
          },
          businessProfile
        );
      }

      for (const item of pullPreview.toUpdate) {
        await updateProspectEnrichmentOrProfile(item.existing.id, {
          email: item.incoming.email,
          phone: item.incoming.phone,
          whatsapp: item.incoming.whatsapp,
          linkedin: item.incoming.linkedin,
          instagram: item.incoming.instagram,
          facebook: item.incoming.facebook,
          website: item.incoming.website,
          status: item.incoming.status,
          notes: item.incoming.notes,
          city: item.incoming.city,
          enriched: Boolean(
            item.incoming.email || item.incoming.whatsapp || item.incoming.linkedin
          ),
        });
      }

      await saveWorkspaceSetting(userId, settings, {
        lastSyncAt: new Date().toISOString(),
        lastSyncDirection: 'pull',
      });

      setFeedback(
        `Import Google Sheets appliqué : ${pullPreview.toCreate.length} ajouté(s), ${pullPreview.toUpdate.length} mis à jour.`
      );
      setPullPreview(null);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur lors de l’application des données.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      {needsWorkspaceAuth && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              Autorisez l’accès Google Sheets et Drive pour créer, lire et synchroniser votre feuille de calcul.
            </span>
          </div>
          <button
            type="button"
            onClick={onRequestGoogleAuth}
            className="rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-950 whitespace-nowrap shrink-0"
          >
            Connecter Google Sheets
          </button>
        </div>
      )}

      {/* Connection & Sheet Creation */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            <h2 className="text-sm font-semibold text-slate-900">
              Créer un nouveau Google Sheet synchronisé
            </h2>
          </div>
          <p className="text-xs leading-relaxed text-slate-600">
            Crée automatiquement un classeur Google Sheets avec les onglets <span className="font-mono">Prospects</span> et <span className="font-mono">Journal_Envois</span> prêts pour une gestion bidirectionnelle.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={newSheetTitle}
              onChange={(e) => setNewSheetTitle(e.target.value)}
              className="flex-1 min-w-[200px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="button"
              disabled={isLoading}
              onClick={() =>
                needsWorkspaceAuth ? onRequestGoogleAuth() : setConfirmMode('create')
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              Créer le Sheet
            </button>
          </div>
        </div>

        <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Link2 className="h-4 w-4 text-blue-600" />
              <h2 className="text-sm font-semibold text-slate-900">
                Connecter un Google Sheet existant
              </h2>
            </div>
            <button
              type="button"
              onClick={loadDriveSheets}
              disabled={isLoading}
              className="text-xs font-medium text-blue-600 hover:underline whitespace-nowrap shrink-0"
            >
              Lister mes Sheets Drive
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={sheetInput}
              onChange={(e) => setSheetInput(e.target.value)}
              placeholder="URL ou ID du Google Sheet..."
              className="flex-1 min-w-[200px] rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
            />
            <button
              type="button"
              disabled={isLoading || !sheetInput.trim()}
              onClick={() => handleConnectExisting()}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              Connecter
            </button>
          </div>

          {driveFiles.length > 0 && (
            <div className="max-h-28 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
              {driveFiles.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => handleConnectExisting(f.id)}
                  className="w-full flex items-center justify-between px-3 py-2 text-left text-xs hover:bg-slate-50"
                >
                  <span className="truncate font-medium text-slate-800">{f.name}</span>
                  <span className="text-blue-600 shrink-0 ml-2">Sélectionner</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {errorMsg}
        </div>
      )}

      {feedback && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}

      {/* Active Sync Panel */}
      {settings?.spreadsheetId && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-semibold text-slate-900">
                  {settings.spreadsheetTitle || 'Feuille connectée'}
                </h3>
                {settings.spreadsheetUrl && (
                  <a
                    href={settings.spreadsheetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline"
                  >
                    Ouvrir dans Google Sheets
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                ID : {settings.spreadsheetId}
                {settings.lastSyncAt &&
                  ` · Dernière sync (${settings.lastSyncDirection}) : ${settings.lastSyncAt
                    .slice(0, 16)
                    .replace('T', ' ')}`}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {availableTabs.length > 0 && (
                <select
                  value={selectedTab}
                  onChange={(e) => setSelectedTab(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800"
                >
                  {availableTabs.map((t) => (
                    <option key={t} value={t}>
                      Onglet : {t}
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                disabled={isLoading}
                onClick={handleAnalyzePull}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {isLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <DownloadCloud className="h-3.5 w-3.5" />
                )}
                Lire depuis Sheet (Pull)
              </button>

              <button
                type="button"
                disabled={isLoading}
                onClick={() =>
                  needsWorkspaceAuth ? onRequestGoogleAuth() : setConfirmMode('push')
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <UploadCloud className="h-3.5 w-3.5" />
                Pousser vers Sheet (Push)
              </button>
            </div>
          </div>

          {/* Pull Diff Preview */}
          {pullPreview && (pullPreview.toCreate.length > 0 || pullPreview.toUpdate.length > 0) && (
            <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-blue-950">
                  Modifications détectées dans Google Sheets : {pullPreview.toCreate.length} nouveau(x) prospect(s), {pullPreview.toUpdate.length} mise(s) à jour
                </p>
                <button
                  type="button"
                  onClick={() => setConfirmMode('pull')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Appliquer dans le CRM
                </button>
              </div>
              <ul className="space-y-1 text-xs text-blue-900">
                {pullPreview.toCreate.slice(0, 5).map((r, i) => (
                  <li key={`c_${i}`}>+ Nouveau : {r.companyName} ({r.email || r.phone || 'sans contact'})</li>
                ))}
                {pullPreview.toUpdate.slice(0, 5).map((u, i) => (
                  <li key={`u_${i}`}>
                    ~ Mise à jour : {u.existing.companyName} (Statut : {u.incoming.status}, Email : {u.incoming.email || '—'})
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Spreadsheet Mirror Preview */}
          <div>
            <p className="mb-2 text-xs font-medium text-slate-600">
              Aperçu des données synchronisées ({prospects.length} ligne(s))
            </p>
            <div className="max-h-80 overflow-auto rounded-lg border border-slate-200">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Entreprise</th>
                    <th className="px-3 py-2 font-semibold">Score</th>
                    <th className="px-3 py-2 font-semibold">Offre Matchée</th>
                    <th className="px-3 py-2 font-semibold">Ville</th>
                    <th className="px-3 py-2 font-semibold">Téléphone</th>
                    <th className="px-3 py-2 font-semibold">Email</th>
                    <th className="px-3 py-2 font-semibold">Statut CRM</th>
                    <th className="px-3 py-2 font-semibold">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {prospects.slice(0, 50).map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-medium text-slate-900 whitespace-nowrap">
                        {p.companyName}
                      </td>
                      <td className="px-3 py-2 font-mono font-semibold text-slate-900 tabular-nums">
                        {p.scoring ? `${p.scoring.score}/100` : '—'}
                      </td>
                      <td className="px-3 py-2 text-blue-700 whitespace-nowrap">
                        {p.scoring?.matchedProduct || '—'}
                      </td>
                      <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{p.city}</td>
                      <td className="px-3 py-2 font-mono text-slate-700 whitespace-nowrap tabular-nums">
                        {p.phone}
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-700">{p.email}</td>
                      <td className="px-3 py-2 font-semibold text-slate-800">{p.status}</td>
                      <td className="px-3 py-2 max-w-[200px] truncate text-slate-500">{p.notes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modals (workspace-integration mandatory rule) */}
      <ConfirmModal
        open={confirmMode === 'create'}
        title="Créer un Google Sheet synchronisé"
        description={`Un nouveau classeur intitulé « ${newSheetTitle} » va être créé dans votre Google Drive et initialisé avec ${prospects.length} prospect(s).`}
        confirmLabel="Créer le classeur"
        onConfirm={executeCreateSheet}
        onCancel={() => setConfirmMode(null)}
      />

      <ConfirmModal
        open={confirmMode === 'push'}
        title="Mettre à jour le Google Sheet"
        description={`Les onglets « ${selectedTab} » (${prospects.length} prospects) et « Journal_Envois » (${sendLogs.length} événements) de votre feuille Google Sheets vont être mis à jour avec les données actuelles du CRM.`}
        confirmLabel="Synchroniser vers Sheet"
        onConfirm={executePushToSheet}
        onCancel={() => setConfirmMode(null)}
      />

      <ConfirmModal
        open={confirmMode === 'pull'}
        title="Importer les modifications depuis Google Sheets"
        description={`Appliquer ${pullPreview?.toCreate.length || 0} ajout(s) et ${pullPreview?.toUpdate.length || 0} modification(s) depuis Google Sheets vers votre base CRM ?`}
        confirmLabel="Importer dans le CRM"
        onConfirm={executeApplyPull}
        onCancel={() => setConfirmMode(null)}
      />
    </div>
  );
};
