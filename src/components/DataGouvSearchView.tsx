import React, { useState } from 'react';
import {
  Building2,
  Search,
  Plus,
  Sparkles,
  Check,
  Loader2,
  UserCheck,
  ChevronLeft,
  ChevronRight,
  Award,
  MapPin,
} from 'lucide-react';
import {
  BusinessProfile,
  DataGouvCandidate,
  OpenDataProfile,
  Prospect,
  SiteAudit,
} from '../types';
import {
  createProspectFromDataGouv,
  updateProspectEnrichmentOrProfile,
} from '../lib/firestoreStore';
import { computeProspectScore } from '../lib/scoringEngine';
import { getIdToken } from '../lib/firebase';

interface DataGouvSearchViewProps {
  userId: string;
  existingProspects: Prospect[];
  businessProfile?: BusinessProfile;
  onNavigateCrm: () => void;
}

const NAF_PRESETS = [
  { code: '', label: 'Tous codes NAF / APE' },
  { code: '68.31Z', label: '68.31Z · Agences immobilières' },
  { code: '43.22A', label: '43.22A · Plomberie / Chauffage (BTP)' },
  { code: '56.10A', label: '56.10A · Restauration traditionnelle' },
  { code: '73.11Z', label: '73.11Z · Agences de publicité / Web' },
  { code: '70.22Z', label: '70.22Z · Conseil aux entreprises' },
  { code: '86.23Z', label: '86.23Z · Pratique dentaire / Santé' },
];

const EFFECTIF_OPTIONS = [
  { code: '', label: 'Tous effectifs' },
  { code: '01', label: '1 à 2 salariés' },
  { code: '02', label: '3 à 5 salariés' },
  { code: '03', label: '6 à 9 salariés' },
  { code: '11', label: '10 à 19 salariés' },
  { code: '12', label: '20 à 49 salariés' },
  { code: '21', label: '50 à 99 salariés' },
];

function formatEuro(val: number): string {
  return new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  }).format(val);
}

export const DataGouvSearchView: React.FC<DataGouvSearchViewProps> = ({
  userId,
  existingProspects,
  businessProfile,
  onNavigateCrm,
}) => {
  const [queryText, setQueryText] = useState('');
  const [zoneInput, setZoneInput] = useState('69');
  const [nafCode, setNafCode] = useState('');
  const [trancheEffectif, setTrancheEffectif] = useState('');
  const [onlyActive, setOnlyActive] = useState(true);
  const [estRge, setEstRge] = useState(false);
  const [estQualiopi, setEstQualiopi] = useState(false);

  const [candidates, setCandidates] = useState<DataGouvCandidate[]>([]);
  const [selectedSirens, setSelectedSirens] = useState<Record<string, boolean>>({});
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalResults, setTotalResults] = useState(0);

  const [isSearching, setIsSearching] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const existingSirenMap: Record<string, boolean> = {};
  for (const p of existingProspects) {
    if (p.openData?.siren) existingSirenMap[p.openData.siren] = true;
  }

  const runSearch = async (targetPage = 1) => {
    setIsSearching(true);
    setErrorMsg(null);
    setStatusNotice(null);

    const cleanZone = zoneInput.trim();
    const isPostalCode = /^\d{5}$/.test(cleanZone);
    const isDept = /^(?:\d{2,3}|2[AB])$/i.test(cleanZone);

    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Authentification requise.');

      const res = await fetch('/api/opendata/search', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          q: queryText.trim(),
          departement: isDept ? cleanZone.toUpperCase() : '',
          codePostal: isPostalCode ? cleanZone : '',
          nafCode: nafCode.trim().toUpperCase(),
          trancheEffectif,
          onlyActive,
          estRge,
          estQualiopi,
          page: targetPage,
          perPage: 15,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erreur API Data.gouv.');

      const results = (data.results || []) as DataGouvCandidate[];
      setCandidates(results);
      setPage(data.page || targetPage);
      setTotalPages(data.totalPages || 1);
      setTotalResults(data.totalResults || 0);

      const nextSel: Record<string, boolean> = {};
      for (const c of results) {
        if (c.siren && !existingSirenMap[c.siren]) {
          nextSel[c.siren] = true;
        }
      }
      setSelectedSirens(nextSel);

      if (results.length === 0) {
        setStatusNotice('Aucune entreprise trouvée sur l’Annuaire Data.gouv pour ces critères.');
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur lors de la recherche Open Data.');
    } finally {
      setIsSearching(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runSearch(1);
  };

  const selectedCandidates = candidates.filter((c) => selectedSirens[c.siren]);

  const toggleAll = () => {
    if (selectedCandidates.length === candidates.length && candidates.length > 0) {
      setSelectedSirens({});
    } else {
      const next: Record<string, boolean> = {};
      for (const c of candidates) next[c.siren] = true;
      setSelectedSirens(next);
    }
  };

  const handleImport = async (withCrossReference: boolean) => {
    if (selectedCandidates.length === 0) return;
    setIsImporting(true);
    setErrorMsg(null);
    setStatusNotice(null);

    try {
      const idToken = withCrossReference ? await getIdToken() : null;
      let importedCount = 0;
      let directorEmailsFound = 0;
      let linkedinFound = 0;

      for (let i = 0; i < selectedCandidates.length; i++) {
        const c = selectedCandidates[i];
        setImportProgress(
          withCrossReference
            ? `Croisement Dirigeant, Open Graph & LinkedIn (${i + 1}/${selectedCandidates.length}) : ${c.companyName}`
            : `Import CRM Data.gouv (${i + 1}/${selectedCandidates.length}) : ${c.companyName}`
        );

        const prospectId = await createProspectFromDataGouv(userId, c, businessProfile);
        importedCount++;

        if (withCrossReference && idToken) {
          try {
            const res = await fetch('/api/opendata/cross-reference', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify({
                companyName: c.companyName,
                city: c.city,
                postalCode: c.postalCode,
                siren: c.siren,
                directorName: c.directorName,
                useWebSearch: true,
              }),
            });

            if (res.ok) {
              const cross = (await res.json()) as {
                website: string;
                phone: string;
                email: string;
                extraEmails: string[];
                whatsapp: string;
                linkedin: string;
                instagram: string;
                facebook: string;
                twitter: string;
                siteSummary: string;
                siteAudit?: SiteAudit;
                openData?: OpenDataProfile;
              };

              if (cross.openData?.directorEmail) directorEmailsFound++;
              if (cross.openData?.directorLinkedIn || cross.linkedin) linkedinFound++;

              const mergedProspect: Prospect = {
                id: prospectId,
                ownerId: userId,
                placeId: '',
                companyName: c.companyName,
                category: c.nafLabel || c.nafCode || 'Entreprise française',
                address: c.address,
                city: c.city,
                lat: c.lat,
                lng: c.lng,
                phone: cross.phone || '',
                website: cross.website || '',
                googleMapsUri: '',
                rating: 0,
                reviewCount: 0,
                email: cross.email || '',
                extraEmails: cross.extraEmails || [],
                whatsapp: cross.whatsapp || '',
                linkedin: cross.linkedin || '',
                instagram: cross.instagram || '',
                facebook: cross.facebook || '',
                twitter: cross.twitter || '',
                siteSummary: cross.siteSummary || '',
                enriched: true,
                siteAudit: cross.siteAudit,
                openData: cross.openData,
                status: cross.email || cross.whatsapp ? 'enrichi' : 'nouveau',
                sequenceId: '',
                currentStep: 0,
                nextActionAt: '',
                lastContactedAt: '',
                gmailThreadId: '',
                gmailMessageId: '',
                notes: '',
                source: 'data_gouv',
              };

              const scoring = computeProspectScore(mergedProspect, businessProfile);

              await updateProspectEnrichmentOrProfile(prospectId, {
                website: mergedProspect.website,
                phone: mergedProspect.phone,
                email: mergedProspect.email,
                extraEmails: mergedProspect.extraEmails,
                whatsapp: mergedProspect.whatsapp,
                linkedin: mergedProspect.linkedin,
                instagram: mergedProspect.instagram,
                facebook: mergedProspect.facebook,
                twitter: mergedProspect.twitter,
                siteSummary: mergedProspect.siteSummary,
                enriched: true,
                siteAudit: mergedProspect.siteAudit,
                openData: mergedProspect.openData,
                scoring,
                status: mergedProspect.status,
              });
            }
          } catch {
            // Continue with next candidate even if one cross-reference fails
          }
        }
      }

      setStatusNotice(
        withCrossReference
          ? `${importedCount} entreprise(s) importée(s) et croisée(s) (${directorEmailsFound} e-mail(s) détecté(s), ${linkedinFound} profil(s) LinkedIn trouvé(s)).`
          : `${importedCount} entreprise(s) ajoutée(s) au CRM depuis l’Annuaire Data.gouv.`
      );
      setSelectedSirens({});
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur lors de l’import Data.gouv.');
    } finally {
      setIsImporting(false);
      setImportProgress('');
    }
  };

  return (
    <div className="space-y-5">
      {/* Search Filter Form */}
      <form onSubmit={handleSubmit} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Entreprise, mot-clé ou SIREN
            </label>
            <input
              type="text"
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
              placeholder="Ex. Cabinet, Menuiserie, 812345678..."
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Département ou CP
            </label>
            <input
              type="text"
              value={zoneInput}
              onChange={(e) => setZoneInput(e.target.value)}
              placeholder="Ex. 69, 75, 33000"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Secteur NAF / APE (ou saisissez un code)
            </label>
            <div className="flex gap-2">
              <select
                value={NAF_PRESETS.some((n) => n.code === nafCode) ? nafCode : ''}
                onChange={(e) => setNafCode(e.target.value)}
                className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-blue-600 focus:outline-none"
              >
                {NAF_PRESETS.map((n) => (
                  <option key={n.code || 'all'} value={n.code}>
                    {n.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={nafCode}
                onChange={(e) => setNafCode(e.target.value)}
                placeholder="Ex. 68.31Z"
                className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Tranche d’effectif
            </label>
            <select
              value={trancheEffectif}
              onChange={(e) => setTrancheEffectif(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-blue-600 focus:outline-none"
            >
              {EFFECTIF_OPTIONS.map((o) => (
                <option key={o.code || 'all'} value={o.code}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyActive}
                onChange={(e) => setOnlyActive(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              Sociétés actives uniquement
            </label>
            <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={estRge}
                onChange={(e) => setEstRge(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              Label RGE
            </label>
            <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={estQualiopi}
                onChange={(e) => setEstQualiopi(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              Label Qualiopi
            </label>
          </div>

          <button
            type="submit"
            disabled={isSearching}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            {isSearching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            Rechercher sur Data.gouv
          </button>
        </div>
      </form>

      {errorMsg && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {errorMsg}
        </div>
      )}

      {statusNotice && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <span>{statusNotice}</span>
          <button
            type="button"
            onClick={onNavigateCrm}
            className="text-sm font-semibold text-emerald-800 underline hover:text-emerald-950 whitespace-nowrap shrink-0"
          >
            Ouvrir la base CRM →
          </button>
        </div>
      )}

      {/* Results List */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/70 px-4 py-3">
          <div className="flex items-center gap-3">
            <Building2 className="h-4 w-4 text-blue-600" />
            <h2 className="text-sm font-semibold text-slate-900">
              Annuaire officiel des entreprises (data.gouv.fr)
            </h2>
            {totalResults > 0 && (
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {totalResults.toLocaleString('fr-FR')} résultat(s)
              </span>
            )}
          </div>

          <div className="flex items-center gap-3">
            {totalPages > 1 && (
              <div className="flex items-center gap-1.5 text-xs text-slate-600">
                <button
                  type="button"
                  disabled={page <= 1 || isSearching}
                  onClick={() => runSearch(page - 1)}
                  className="rounded border border-slate-300 bg-white p-1 hover:bg-slate-50 disabled:opacity-40"
                  aria-label="Page précédente"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="font-mono tabular-nums px-1">
                  {page} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= totalPages || isSearching}
                  onClick={() => runSearch(page + 1)}
                  className="rounded border border-slate-300 bg-white p-1 hover:bg-slate-50 disabled:opacity-40"
                  aria-label="Page suivante"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            {candidates.length > 0 && (
              <button
                type="button"
                onClick={toggleAll}
                className="text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap shrink-0"
              >
                {selectedCandidates.length === candidates.length ? 'Tout désélectionner' : 'Tout sélectionner'}
              </button>
            )}
          </div>
        </div>

        {candidates.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <Building2 className="h-8 w-8 text-slate-300" />
            <p className="mt-3 text-sm font-medium text-slate-700">
              Ciblez des entreprises françaises par code NAF, effectif et dirigeants officiels
            </p>
            <p className="mt-1 max-w-lg text-xs leading-relaxed text-slate-500">
              Lors de l’import avec croisement, ProspecMap interroge l’Annuaire Data.gouv, recherche le site officiel et le profil LinkedIn du dirigeant, extrait les balises Open Graph &amp; Schema.org et vérifie les serveurs MX pour déduire les coordonnées e-mail exactes.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {candidates.map((c) => {
              const isSelected = Boolean(selectedSirens[c.siren]);
              const alreadyInCrm = Boolean(existingSirenMap[c.siren]);

              return (
                <div
                  key={c.siren}
                  onClick={() =>
                    setSelectedSirens((prev) => ({ ...prev, [c.siren]: !prev[c.siren] }))
                  }
                  className={`flex flex-wrap items-start justify-between gap-4 px-4 py-3.5 cursor-pointer transition-colors ${
                    isSelected ? 'bg-blue-50/40' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() =>
                        setSelectedSirens((prev) => ({ ...prev, [c.siren]: !prev[c.siren] }))
                      }
                      onClick={(e) => e.stopPropagation()}
                      className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600"
                      aria-label={`Sélectionner ${c.companyName}`}
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold text-slate-900">{c.companyName}</p>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-mono text-slate-600">
                          SIREN {c.siren}
                        </span>
                        {c.legalForm && (
                          <span className="text-xs font-medium text-slate-600">{c.legalForm}</span>
                        )}
                        {alreadyInCrm && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                            <Check className="h-3.5 w-3.5" />
                            Dans CRM
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                        {c.nafLabel && <span>{c.nafLabel}</span>}
                        {c.nafCode && (
                          <span className="font-mono text-[11px] text-slate-500">({c.nafCode})</span>
                        )}
                        {c.employeeRange && <span>· {c.employeeRange}</span>}
                        {c.revenue > 0 && (
                          <span className="font-mono font-medium text-slate-800 tabular-nums">
                            · CA {formatEuro(c.revenue)}
                            {c.revenueYear ? ` (${c.revenueYear})` : ''}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                        {c.directorName ? (
                          <span className="inline-flex items-center gap-1 font-medium text-blue-800">
                            <UserCheck className="h-3.5 w-3.5 text-blue-600" />
                            {c.directorName}
                            {c.directorRole ? ` (${c.directorRole})` : ''}
                          </span>
                        ) : (
                          <span className="text-slate-400">Dirigeant non publié</span>
                        )}
                        {c.address && (
                          <span className="inline-flex items-center gap-1 truncate max-w-md">
                            <MapPin className="h-3 w-3 shrink-0 text-slate-400" />
                            {c.address}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {c.labels.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {c.labels.map((lbl) => (
                        <span
                          key={lbl}
                          className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800"
                        >
                          <Award className="h-3 w-3" />
                          {lbl}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {candidates.length > 0 && (
          <div className="border-t border-slate-200 bg-slate-50 px-4 py-3">
            {isImporting ? (
              <div className="flex items-center gap-2 text-xs font-medium text-blue-700">
                <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                <span className="truncate">{importProgress}</span>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-slate-600 tabular-nums">
                  {selectedCandidates.length} entreprise(s) sélectionnée(s)
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={selectedCandidates.length === 0}
                    onClick={() => handleImport(false)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Ajouter au CRM
                  </button>
                  <button
                    type="button"
                    disabled={selectedCandidates.length === 0}
                    onClick={() => handleImport(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Importer + Croisement Dirigeant, Open Graph &amp; LinkedIn
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
