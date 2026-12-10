import React, { useState, useMemo } from 'react';
import {
  Search,
  Sparkles,
  Mail,
  Phone,
  Globe,
  MessageCircle,
  Trash2,
  Send,
  X,
  Plus,
  ExternalLink,
  Loader2,
  CheckCircle2,
  Target,
  ArrowUpDown,
  Building2,
  UserCheck,
  Linkedin,
} from 'lucide-react';
import {
  BusinessProfile,
  EmailConfidence,
  OpenDataProfile,
  Prospect,
  ProspectStatus,
  ScoreTier,
  Sequence,
  SiteAudit,
} from '../types';
import {
  createManualOrSheetProspect,
  deleteProspectById,
  updateProspectEnrichmentOrProfile,
  updateProspectSequenceProgress,
} from '../lib/firestoreStore';
import { computeProspectScore, DEFAULT_SITE_AUDIT } from '../lib/scoringEngine';
import { getIdToken } from '../lib/firebase';

function safeHref(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
}

const CONFIDENCE_BADGE: Record<EmailConfidence, { label: string; cls: string }> = {
  verifie_site: { label: 'Vérifié site', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  deduit_mx: { label: 'MX actif', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  generique: { label: 'Générique', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  inconnu: { label: 'Non vérifié', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
};

interface ProspectsCrmViewProps {
  userId: string;
  prospects: Prospect[];
  sequences: Sequence[];
  businessProfile?: BusinessProfile;
  onGoToSequences: () => void;
  onGoToOutreach: () => void;
  onGoToScoring: () => void;
}

const STATUS_LABELS: Record<ProspectStatus, { label: string; color: string }> = {
  nouveau: { label: 'Nouveau', color: 'text-slate-700' },
  enrichi: { label: 'Enrichi', color: 'text-blue-700' },
  en_sequence: { label: 'En séquence', color: 'text-indigo-700' },
  envoye: { label: 'Contacté', color: 'text-amber-700' },
  repondu: { label: 'Répondu', color: 'text-emerald-700' },
  qualifie: { label: 'Qualifié', color: 'text-emerald-800' },
  desinscrit: { label: 'Désinscrit', color: 'text-red-700' },
};

export const ProspectsCrmView: React.FC<ProspectsCrmViewProps> = ({
  userId,
  prospects,
  sequences,
  businessProfile,
  onGoToSequences,
  onGoToOutreach,
  onGoToScoring,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [scoreFilter, setScoreFilter] = useState<'all' | ScoreTier>('all');
  const [sortByScore, setSortByScore] = useState<boolean>(true);
  const [channelFilter, setChannelFilter] = useState<'all' | 'email' | 'whatsapp' | 'social'>('all');
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [activeProspect, setActiveProspect] = useState<Prospect | null>(null);
  const [targetSeqId, setTargetSeqId] = useState<string>(sequences[0]?.id || '');

  const [isEnriching, setIsEnriching] = useState(false);
  const [enrichProgress, setEnrichProgress] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const [showAddModal, setShowAddModal] = useState(false);
  const [newCompany, setNewCompany] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newWebsite, setNewWebsite] = useState('');
  const [newCity, setNewCity] = useState('');
  const [newCategory, setNewCategory] = useState('');

  // Editable detail fields
  const [editDraft, setEditDraft] = useState<Partial<Prospect>>({});
  const [editSocialFollowers, setEditSocialFollowers] = useState<number>(0);

  const openDetail = (p: Prospect) => {
    setActiveProspect(p);
    setEditSocialFollowers(p.siteAudit?.socialFollowers || 0);
    setEditDraft({
      email: p.email,
      phone: p.phone,
      whatsapp: p.whatsapp,
      linkedin: p.linkedin,
      instagram: p.instagram,
      facebook: p.facebook,
      website: p.website,
      status: p.status,
      notes: p.notes,
    });
  };

  const filtered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const list = prospects.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (scoreFilter !== 'all') {
        const tier = p.scoring?.tier || 'non_score';
        if (tier !== scoreFilter) return false;
      }
      if (channelFilter === 'email' && !p.email) return false;
      if (channelFilter === 'whatsapp' && !p.whatsapp) return false;
      if (channelFilter === 'social' && !p.linkedin && !p.instagram && !p.facebook) return false;
      if (!q) return true;
      return (
        p.companyName.toLowerCase().includes(q) ||
        p.city.toLowerCase().includes(q) ||
        p.email.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        (p.siteAudit?.cms || '').toLowerCase().includes(q) ||
        (p.scoring?.matchedProduct || '').toLowerCase().includes(q) ||
        (p.openData?.directorName || '').toLowerCase().includes(q) ||
        (p.openData?.siren || '').toLowerCase().includes(q)
      );
    });
    if (sortByScore) {
      return [...list].sort((a, b) => (b.scoring?.score ?? -1) - (a.scoring?.score ?? -1));
    }
    return list;
  }, [prospects, searchTerm, statusFilter, scoreFilter, sortByScore, channelFilter]);

  const selectedList = filtered.filter((p) => selectedIds[p.id]);

  const toggleAll = () => {
    if (selectedList.length === filtered.length && filtered.length > 0) {
      setSelectedIds({});
    } else {
      const next: Record<string, boolean> = {};
      for (const p of filtered) next[p.id] = true;
      setSelectedIds(next);
    }
  };

  const handleBatchEnrich = async () => {
    const targets = selectedList.length > 0 ? selectedList : filtered.filter((p) => !p.enriched);
    if (targets.length === 0) return;
    setIsEnriching(true);
    setFeedback(null);

    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Session expirée.');
      let foundCount = 0;

      for (let i = 0; i < targets.length; i++) {
        const p = targets[i];
        if (p.status === 'desinscrit') continue;
        setEnrichProgress(`Audit technique, réseaux & contacts (${i + 1}/${targets.length}) : ${p.companyName}`);
        const res = await fetch('/api/enrich', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            website: p.website,
            phone: p.phone,
            existingSocials: {
              linkedin: p.linkedin,
              instagram: p.instagram,
              facebook: p.facebook,
              twitter: p.twitter,
            },
          }),
        });

        if (res.ok) {
          const data = (await res.json()) as {
            email: string;
            extraEmails: string[];
            whatsapp: string;
            linkedin: string;
            instagram: string;
            facebook: string;
            twitter: string;
            siteSummary: string;
            siteAudit?: SiteAudit;
          };
          if (data.email) foundCount++;
          const mergedProspect: Prospect = {
            ...p,
            email: p.email || data.email || '',
            extraEmails: data.extraEmails || [],
            whatsapp: p.whatsapp || data.whatsapp || '',
            linkedin: p.linkedin || data.linkedin || '',
            instagram: p.instagram || data.instagram || '',
            facebook: p.facebook || data.facebook || '',
            twitter: p.twitter || data.twitter || '',
            siteSummary: data.siteSummary || p.siteSummary || '',
            enriched: true,
            siteAudit: data.siteAudit || p.siteAudit,
          };
          const scoring = computeProspectScore(mergedProspect, businessProfile);

          await updateProspectEnrichmentOrProfile(p.id, {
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
            scoring,
            status:
              p.status === 'nouveau' && (mergedProspect.email || mergedProspect.whatsapp)
                ? 'enrichi'
                : p.status,
          });
        }
      }
      setFeedback(`Enrichissement & scoring terminés : ${targets.length} fiche(s) analysée(s), ${foundCount} nouvel e-mail(s).`);
    } catch (err: unknown) {
      setFeedback(err instanceof Error ? err.message : 'Erreur d’enrichissement.');
    } finally {
      setIsEnriching(false);
      setEnrichProgress('');
    }
  };

  const crossReferenceSingle = async (
    p: Prospect,
    idToken: string
  ): Promise<{ updated: Prospect; foundDirector: boolean; foundEmail: boolean }> => {
    const res = await fetch('/api/opendata/cross-reference', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        companyName: p.companyName,
        city: p.city,
        siren: p.openData?.siren || '',
        website: p.website,
        phone: p.phone,
        email: p.email,
        directorName: p.openData?.directorName || '',
        existingSocials: {
          linkedin: p.linkedin,
          instagram: p.instagram,
          facebook: p.facebook,
          twitter: p.twitter,
        },
        useWebSearch: true,
      }),
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `Échec croisement pour ${p.companyName}`);
    }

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

    const preferredEmail =
      p.email ||
      (cross.openData?.emailConfidence === 'verifie_site' ? cross.openData.directorEmail : '') ||
      cross.email ||
      cross.openData?.directorEmail ||
      '';

    const mergedProspect: Prospect = {
      ...p,
      website: p.website || cross.website || '',
      phone: p.phone || cross.phone || '',
      email: preferredEmail,
      extraEmails: Array.from(new Set([...(p.extraEmails || []), ...(cross.extraEmails || [])])).slice(0, 10),
      whatsapp: p.whatsapp || cross.whatsapp || '',
      linkedin: p.linkedin || cross.linkedin || '',
      instagram: p.instagram || cross.instagram || '',
      facebook: p.facebook || cross.facebook || '',
      twitter: p.twitter || cross.twitter || '',
      siteSummary: cross.siteSummary || p.siteSummary || '',
      enriched: true,
      siteAudit: cross.siteAudit || p.siteAudit,
      openData: cross.openData || p.openData,
      status:
        p.status === 'nouveau' && (preferredEmail || p.whatsapp || cross.whatsapp)
          ? 'enrichi'
          : p.status,
    };

    const scoring = computeProspectScore(mergedProspect, businessProfile);
    mergedProspect.scoring = scoring;

    await updateProspectEnrichmentOrProfile(p.id, {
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

    return {
      updated: mergedProspect,
      foundDirector: Boolean(mergedProspect.openData?.directorName),
      foundEmail: Boolean(mergedProspect.email),
    };
  };

  const handleBatchCrossReference = async () => {
    const targets =
      selectedList.length > 0
        ? selectedList
        : filtered.filter((p) => !p.openData?.siren || !p.openData?.directorEmail);
    if (targets.length === 0) return;
    setIsEnriching(true);
    setFeedback(null);

    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Session expirée.');
      let directorsCount = 0;
      let emailsCount = 0;

      for (let i = 0; i < targets.length; i++) {
        const p = targets[i];
        if (p.status === 'desinscrit') continue;
        setEnrichProgress(
          `Croisement Data.gouv, Open Graph & LinkedIn (${i + 1}/${targets.length}) : ${p.companyName}`
        );
        try {
          const res = await crossReferenceSingle(p, idToken);
          if (res.foundDirector) directorsCount++;
          if (res.foundEmail) emailsCount++;
        } catch {
          // Continue with next prospect
        }
      }
      setFeedback(
        `Croisement terminé (${targets.length} fiche(s)) : ${directorsCount} dirigeant(s) identifié(s), ${emailsCount} e-mail(s) disponible(s).`
      );
    } catch (err: unknown) {
      setFeedback(err instanceof Error ? err.message : 'Erreur lors du croisement Open Data.');
    } finally {
      setIsEnriching(false);
      setEnrichProgress('');
    }
  };

  const handleSingleCrossReference = async (p: Prospect) => {
    setIsEnriching(true);
    setFeedback(null);
    setEnrichProgress(`Croisement Data.gouv, Open Graph & LinkedIn pour ${p.companyName}...`);
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Session expirée.');
      const res = await crossReferenceSingle(p, idToken);
      setActiveProspect(res.updated);
      setEditDraft({
        email: res.updated.email,
        phone: res.updated.phone,
        whatsapp: res.updated.whatsapp,
        linkedin: res.updated.linkedin,
        instagram: res.updated.instagram,
        facebook: res.updated.facebook,
        website: res.updated.website,
        status: res.updated.status,
        notes: res.updated.notes,
      });
      setEditSocialFollowers(res.updated.siteAudit?.socialFollowers || 0);
      setFeedback(
        `Croisement terminé : ${res.updated.openData?.directorName || 'entreprise vérifiée'}${
          res.updated.openData?.directorEmail ? ` · ${res.updated.openData.directorEmail}` : ''
        }.`
      );
    } catch (err: unknown) {
      setFeedback(err instanceof Error ? err.message : 'Erreur lors du croisement.');
    } finally {
      setIsEnriching(false);
      setEnrichProgress('');
    }
  };

  const handleRecalculateVisibleScores = async () => {
    const targets = selectedList.length > 0 ? selectedList : filtered;
    if (targets.length === 0) return;
    setIsEnriching(true);
    setFeedback(null);
    try {
      for (let i = 0; i < targets.length; i++) {
        const p = targets[i];
        setEnrichProgress(`Recalcul scoring (${i + 1}/${targets.length}) : ${p.companyName}`);
        const scoring = computeProspectScore(p, businessProfile);
        await updateProspectEnrichmentOrProfile(p.id, { scoring });
      }
      setFeedback(`Scoring recalculé pour ${targets.length} prospect(s).`);
    } finally {
      setIsEnriching(false);
      setEnrichProgress('');
    }
  };

  const handleEnrollSequence = async () => {
    const seqId = targetSeqId || sequences[0]?.id;
    if (!seqId) {
      onGoToSequences();
      return;
    }
    const eligible = selectedList.filter((p) => p.status !== 'desinscrit');
    if (eligible.length === 0) return;

    const nowIso = new Date().toISOString();
    for (const p of eligible) {
      await updateProspectSequenceProgress(p.id, {
        sequenceId: seqId,
        currentStep: 1,
        status: 'en_sequence',
        nextActionAt: nowIso,
      });
    }
    setFeedback(`${eligible.length} prospect(s) inscrit(s) dans la séquence.`);
    setSelectedIds({});
  };

  const handleDeleteSelected = async () => {
    for (const p of selectedList) {
      await deleteProspectById(p.id);
    }
    setSelectedIds({});
    if (activeProspect && selectedIds[activeProspect.id]) {
      setActiveProspect(null);
    }
  };

  const handleSaveDetail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProspect) return;
    const nextAudit: SiteAudit = {
      ...(activeProspect.siteAudit || DEFAULT_SITE_AUDIT),
      socialFollowers: Math.max(0, Number(editSocialFollowers) || 0),
    };
    const nextOpenData = activeProspect.openData
      ? {
          ...activeProspect.openData,
          directorEmail: editDraft.email || activeProspect.openData.directorEmail,
        }
      : undefined;
    const mergedProspect = {
      ...activeProspect,
      ...editDraft,
      siteAudit: nextAudit,
      ...(nextOpenData ? { openData: nextOpenData } : {}),
    } as Prospect;
    const scoring = computeProspectScore(mergedProspect, businessProfile);

    await updateProspectEnrichmentOrProfile(activeProspect.id, {
      ...editDraft,
      siteAudit: nextAudit,
      ...(nextOpenData ? { openData: nextOpenData } : {}),
      scoring,
    });
    setActiveProspect({ ...mergedProspect, scoring });
    setFeedback(`Fiche ${activeProspect.companyName} mise à jour (score : ${scoring.score}/100).`);
  };

  const handleAddManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCompany.trim()) return;
    await createManualOrSheetProspect(
      userId,
      {
        companyName: newCompany.trim(),
        category: newCategory.trim() || 'Entreprise',
        city: newCity.trim(),
        address: '',
        phone: newPhone.trim(),
        email: newEmail.trim().toLowerCase(),
        whatsapp: '',
        linkedin: '',
        instagram: '',
        facebook: '',
        website: newWebsite.trim(),
        rating: 0,
        status: newEmail.trim() ? 'enrichi' : 'nouveau',
        notes: '',
        source: 'manuel',
      },
      businessProfile
    );
    setNewCompany('');
    setNewEmail('');
    setNewPhone('');
    setNewWebsite('');
    setNewCity('');
    setNewCategory('');
    setShowAddModal(false);
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[260px]">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filtrer entreprise, ville, e-mail..."
              className="w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 py-1.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            <option value="all">Tous les statuts</option>
            {Object.entries(STATUS_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>

          <select
            value={scoreFilter}
            onChange={(e) => setScoreFilter(e.target.value as 'all' | ScoreTier)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            <option value="all">Tous les scores</option>
            <option value="chaud">Chaud (&gt;= 70)</option>
            <option value="tiede">Tiède (45–69)</option>
            <option value="froid">Froid (&lt; 45)</option>
          </select>

          <button
            type="button"
            onClick={() => setSortByScore((prev) => !prev)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
              sortByScore
                ? 'border-blue-300 bg-blue-50 text-blue-700'
                : 'border-slate-300 bg-white text-slate-600'
            }`}
          >
            <ArrowUpDown className="h-3.5 w-3.5" />
            Tri Score
          </button>

          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            {(
              [
                ['all', 'Tous'],
                ['email', 'Email'],
                ['whatsapp', 'WhatsApp'],
                ['social', 'Réseaux'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setChannelFilter(key)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  channelFilter === key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onGoToScoring}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Target className="h-3.5 w-3.5 text-blue-600" />
            Critères &amp; Offres
          </button>
          <button
            type="button"
            disabled={isEnriching || filtered.length === 0}
            onClick={handleRecalculateVisibleScores}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            Recalculer scores
          </button>
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            Ajouter
          </button>
          <button
            type="button"
            disabled={isEnriching || filtered.length === 0}
            onClick={handleBatchCrossReference}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {isEnriching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Building2 className="h-3.5 w-3.5" />}
            Croiser Data.gouv + LinkedIn ({selectedList.length > 0 ? selectedList.length : 'auto'})
          </button>
          <button
            type="button"
            disabled={isEnriching || filtered.length === 0}
            onClick={handleBatchEnrich}
            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {isEnriching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            Enrichir ({selectedList.length > 0 ? selectedList.length : 'non enrichis'})
          </button>
        </div>
      </div>

      {/* Bulk Sequence Enrollment Bar */}
      {selectedList.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-2.5">
          <span className="text-xs font-semibold text-blue-900 tabular-nums">
            {selectedList.length} prospect(s) sélectionné(s)
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {sequences.length > 0 && (
              <select
                value={targetSeqId || sequences[0]?.id}
                onChange={(e) => setTargetSeqId(e.target.value)}
                className="rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              >
                {sequences.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={handleEnrollSequence}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0"
            >
              <Send className="h-3.5 w-3.5" />
              {sequences.length > 0 ? 'Inscrire en séquence' : 'Créer une séquence'}
            </button>
            <button
              type="button"
              onClick={handleDeleteSelected}
              className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap shrink-0"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Supprimer
            </button>
          </div>
        </div>
      )}

      {(isEnriching || feedback) && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-700">
          <div className="flex items-center gap-2">
            {isEnriching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            )}
            <span>{isEnriching ? enrichProgress : feedback}</span>
          </div>
          {!isEnriching && (
            <button
              type="button"
              onClick={onGoToOutreach}
              className="font-medium text-blue-600 hover:underline whitespace-nowrap shrink-0"
            >
              Aller à la file d’envoi →
            </button>
          )}
        </div>
      )}

      {/* High-Density Data Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="w-10 px-4 py-3">
                  <input
                    type="checkbox"
                    checked={filtered.length > 0 && selectedList.length === filtered.length}
                    onChange={toggleAll}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                    aria-label="Tout sélectionner"
                  />
                </th>
                <th className="px-3 py-3">Entreprise</th>
                <th className="px-3 py-3">Dirigeant &amp; SIREN</th>
                <th className="px-3 py-3">Score &amp; Fit Offre</th>
                <th className="px-3 py-3">Audit Tech (CMS / SEO)</th>
                <th className="px-3 py-3">E-mail</th>
                <th className="px-3 py-3">Téléphone / WhatsApp</th>
                <th className="px-3 py-3">Réseaux</th>
                <th className="px-3 py-3">Statut</th>
                <th className="px-3 py-3 text-right">Étape</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-6 py-12 text-center text-sm text-slate-500">
                    Aucun prospect dans cette vue. Recherchez des entreprises sur Google Maps, Data.gouv ou importez depuis Google Sheets.
                  </td>
                </tr>
              ) : (
                filtered.map((p) => {
                  const st = STATUS_LABELS[p.status] || STATUS_LABELS.nouveau;
                  const scoreVal = p.scoring?.score;
                  const scoreBadgeClass =
                    scoreVal === undefined
                      ? 'bg-slate-100 text-slate-500'
                      : scoreVal >= 70
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : scoreVal >= 45
                      ? 'bg-amber-50 text-amber-700 border border-amber-200'
                      : 'bg-slate-100 text-slate-600 border border-slate-200';
                  const conf = p.openData?.emailConfidence
                    ? CONFIDENCE_BADGE[p.openData.emailConfidence]
                    : null;
                  return (
                    <tr
                      key={p.id}
                      onClick={() => openDetail(p)}
                      className="cursor-pointer transition-colors hover:bg-slate-50"
                    >
                      <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={Boolean(selectedIds[p.id])}
                          onChange={() =>
                            setSelectedIds((prev) => ({ ...prev, [p.id]: !prev[p.id] }))
                          }
                          className="h-4 w-4 rounded border-slate-300 text-blue-600"
                          aria-label={`Sélectionner ${p.companyName}`}
                        />
                      </td>
                      <td className="px-3 py-2.5 max-w-[200px]">
                        <p className="truncate font-medium text-slate-900">{p.companyName}</p>
                        <p className="truncate text-xs text-slate-500">
                          {p.category}
                          {p.city ? ` · ${p.city}` : ''}
                          {p.rating > 0 ? ` · ${p.rating.toFixed(1)}★ (${p.reviewCount})` : ''}
                        </p>
                      </td>
                      <td className="px-3 py-2.5 max-w-[180px]">
                        {p.openData?.directorName || p.openData?.siren ? (
                          <div className="text-xs">
                            <p className="truncate font-medium text-slate-800">
                              {p.openData?.directorName || 'Entreprise identifiée'}
                            </p>
                            <p className="truncate text-[11px] font-mono text-slate-500">
                              {p.openData?.siren ? `SIREN ${p.openData.siren}` : ''}
                              {p.openData?.directorRole ? ` · ${p.openData.directorRole}` : ''}
                            </p>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">Non croisé</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 max-w-[190px]">
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded-md px-2 py-0.5 text-xs font-mono font-bold tabular-nums shrink-0 ${scoreBadgeClass}`}
                          >
                            {scoreVal !== undefined ? `${scoreVal}/100` : '—'}
                          </span>
                          {p.scoring?.matchedProduct && (
                            <span className="truncate text-xs font-medium text-slate-700">
                              {p.scoring.matchedProduct}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 max-w-[180px]">
                        {p.enriched ? (
                          <div className="text-xs">
                            <p className="truncate font-medium text-slate-800">
                              {p.siteAudit?.cms || 'Inconnu'}
                              {p.siteAudit?.cmsVersion ? ` ${p.siteAudit.cmsVersion}` : ''}
                              {p.siteAudit?.cmsOutdated ? ' (ancien)' : ''}
                            </p>
                            <p className="truncate text-[11px] font-mono text-slate-500 tabular-nums">
                              SEO {p.siteAudit?.seoScore ?? 0}/100
                              {p.siteAudit?.siteYear ? ` · ${p.siteAudit.siteYear}` : ''}
                            </p>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">Non audité</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 max-w-[200px]">
                        {p.email ? (
                          <div className="space-y-0.5">
                            <span className="inline-flex items-center gap-1.5 truncate text-xs font-mono text-slate-800 max-w-full">
                              <Mail className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                              <span className="truncate">{p.email}</span>
                            </span>
                            {conf && (
                              <span
                                className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${conf.cls}`}
                              >
                                {conf.label}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">À enrichir</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-col gap-0.5 text-xs">
                          {p.phone && (
                            <span className="font-mono tabular-nums text-slate-700">{p.phone}</span>
                          )}
                          {safeHref(p.whatsapp) && (
                            <a
                              href={safeHref(p.whatsapp)}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 font-medium text-emerald-700 hover:underline"
                            >
                              <MessageCircle className="h-3 w-3" />
                              WhatsApp prêt
                            </a>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <div className="flex flex-col gap-0.5 text-xs text-slate-600">
                          <div className="flex items-center gap-2">
                            {safeHref(p.openData?.directorLinkedIn || p.linkedin) && (
                              <a
                                href={safeHref(p.openData?.directorLinkedIn || p.linkedin)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-medium text-blue-700 hover:underline"
                              >
                                {p.openData?.directorLinkedIn ? 'LinkedIn Dir.' : 'LinkedIn'}
                              </a>
                            )}
                            {safeHref(p.instagram) && (
                              <a
                                href={safeHref(p.instagram)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-medium text-pink-700 hover:underline"
                              >
                                IG
                              </a>
                            )}
                            {safeHref(p.facebook) && (
                              <a
                                href={safeHref(p.facebook)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-medium text-slate-700 hover:underline"
                              >
                                FB
                              </a>
                            )}
                            {!safeHref(p.openData?.directorLinkedIn || p.linkedin) &&
                              !safeHref(p.instagram) &&
                              !safeHref(p.facebook) && <span className="text-slate-400">—</span>}
                          </div>
                          {(p.siteAudit?.socialFollowers || 0) > 0 && (
                            <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                              {p.siteAudit?.socialFollowers.toLocaleString('fr-FR')} ab.
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={`text-xs font-semibold ${st.color}`}>{st.label}</span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums text-slate-600">
                        {p.currentStep > 0 ? `Étape ${p.currentStep}` : '—'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Prospect Detail Drawer */}
      {activeProspect && (
        <div className="fixed inset-0 z-40 flex justify-end bg-slate-950/35">
          <div className="h-full w-full max-w-lg overflow-y-auto border-l border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h3 className="text-lg font-semibold text-slate-900">{activeProspect.companyName}</h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  {activeProspect.category}
                  {activeProspect.address ? ` · ${activeProspect.address}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveProspect(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Fermer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Quick Channel Actions */}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isEnriching}
                onClick={() => handleSingleCrossReference(activeProspect)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
              >
                {isEnriching ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Building2 className="h-3.5 w-3.5" />
                )}
                Croiser Data.gouv, Dirigeant &amp; Open Graph
              </button>
              {activeProspect.phone && (
                <a
                  href={`tel:${activeProspect.phone}`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Phone className="h-3.5 w-3.5" />
                  Appeler
                </a>
              )}
              {safeHref(activeProspect.whatsapp) && (
                <a
                  href={safeHref(activeProspect.whatsapp)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  Ouvrir WhatsApp
                </a>
              )}
              {safeHref(activeProspect.website) && (
                <a
                  href={safeHref(activeProspect.website)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Globe className="h-3.5 w-3.5" />
                  Site web
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>

            {/* Data.gouv Open Data, Dirigeant, LinkedIn & Open Graph Card */}
            {activeProspect.openData && (
              <div className="mt-4 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <UserCheck className="h-4 w-4 text-indigo-700" />
                    <p className="text-xs font-semibold text-slate-900">
                      Annuaire Data.gouv, Dirigeant &amp; Open Graph
                    </p>
                  </div>
                  {activeProspect.openData.siren && (
                    <span className="rounded bg-white border border-indigo-200 px-2 py-0.5 text-[11px] font-mono text-slate-700">
                      SIREN {activeProspect.openData.siren}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg bg-white border border-slate-200 p-2">
                    <span className="text-slate-400 block">Dirigeant officiel</span>
                    <span className="font-semibold text-slate-900">
                      {activeProspect.openData.directorName || 'Non renseigné'}
                    </span>
                    {activeProspect.openData.directorRole && (
                      <span className="block text-[11px] text-slate-500">
                        {activeProspect.openData.directorRole}
                      </span>
                    )}
                  </div>
                  <div className="rounded-lg bg-white border border-slate-200 p-2">
                    <span className="text-slate-400 block">Structure &amp; Effectif</span>
                    <span className="font-medium text-slate-900">
                      {activeProspect.openData.legalForm || '—'}
                      {activeProspect.openData.employeeRange
                        ? ` · ${activeProspect.openData.employeeRange}`
                        : ''}
                    </span>
                    {activeProspect.openData.creationDate && (
                      <span className="block text-[11px] font-mono text-slate-500">
                        Créée le {activeProspect.openData.creationDate}
                      </span>
                    )}
                  </div>
                  {(activeProspect.openData.nafLabel || activeProspect.openData.revenue > 0) && (
                    <div className="col-span-2 rounded-lg bg-white border border-slate-200 p-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-slate-700 truncate">
                        {activeProspect.openData.nafCode
                          ? `${activeProspect.openData.nafCode} · `
                          : ''}
                        {activeProspect.openData.nafLabel}
                      </span>
                      {activeProspect.openData.revenue > 0 && (
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">
                          CA{' '}
                          {new Intl.NumberFormat('fr-FR', {
                            style: 'currency',
                            currency: 'EUR',
                            maximumFractionDigits: 0,
                          }).format(activeProspect.openData.revenue)}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* LinkedIn Dirigeant + Fallback Search */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {safeHref(activeProspect.openData.directorLinkedIn) && (
                    <a
                      href={safeHref(activeProspect.openData.directorLinkedIn)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 font-medium text-blue-800 hover:bg-blue-100"
                    >
                      <Linkedin className="h-3.5 w-3.5" />
                      LinkedIn Dirigeant
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  {safeHref(activeProspect.openData.directorLinkedInSearchUrl) && (
                    <a
                      href={safeHref(activeProspect.openData.directorLinkedInSearchUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Search className="h-3 w-3" />
                      Rechercher dirigeant sur LinkedIn
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  {activeProspect.openData.mxValid && activeProspect.openData.mxProvider && (
                    <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                      MX actif : {activeProspect.openData.mxProvider}
                    </span>
                  )}
                </div>

                {/* Email Candidates Selector */}
                {activeProspect.openData.emailCandidates.length > 0 && (
                  <div className="space-y-1.5 border-t border-indigo-200/70 pt-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-slate-700">
                        Adresses e-mail dirigeant détectées / déduites (clic = sélectionner) :
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                          CONFIDENCE_BADGE[activeProspect.openData.emailConfidence].cls
                        }`}
                      >
                        {CONFIDENCE_BADGE[activeProspect.openData.emailConfidence].label}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {activeProspect.openData.emailCandidates.map((candEmail) => {
                        const isPicked = editDraft.email === candEmail;
                        return (
                          <button
                            key={candEmail}
                            type="button"
                            onClick={() => setEditDraft({ ...editDraft, email: candEmail })}
                            className={`rounded-md border px-2 py-1 text-[11px] font-mono transition-colors ${
                              isPicked
                                ? 'border-blue-600 bg-blue-600 text-white'
                                : 'border-slate-300 bg-white text-slate-800 hover:border-blue-400'
                            }`}
                          >
                            {candEmail}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Open Graph & Schema.org summary */}
                {(activeProspect.openData.openGraph?.title ||
                  activeProspect.openData.openGraph?.description ||
                  (activeProspect.openData.openGraph?.schemaFounders?.length || 0) > 0) && (
                  <div className="border-t border-indigo-200/70 pt-2 text-[11px] text-slate-700 space-y-0.5">
                    <p className="font-semibold text-slate-800">Métadonnées Open Graph &amp; Schema.org :</p>
                    {activeProspect.openData.openGraph?.title && (
                      <p className="truncate">
                        <span className="text-slate-500">og:title :</span>{' '}
                        {activeProspect.openData.openGraph.title}
                      </p>
                    )}
                    {activeProspect.openData.openGraph?.description && (
                      <p className="line-clamp-2 text-slate-600">
                        {activeProspect.openData.openGraph.description}
                      </p>
                    )}
                    {(activeProspect.openData.openGraph?.schemaFounders?.length || 0) > 0 && (
                      <p className="text-indigo-800">
                        Fondateurs Schema.org :{' '}
                        {activeProspect.openData.openGraph?.schemaFounders.join(', ')}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Scoring & Technical Audit Card */}
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-slate-900">
                    Scoring &amp; Audit Technique
                  </p>
                  {activeProspect.scoring?.matchedProduct && (
                    <p className="text-xs font-medium text-blue-700">
                      Offre recommandée : {activeProspect.scoring.matchedProduct}
                    </p>
                  )}
                </div>
                <span className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-sm font-mono font-bold text-slate-900 tabular-nums">
                  {activeProspect.scoring?.score ?? 0}/100
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-lg bg-white border border-slate-200 p-2">
                  <span className="text-slate-400 block">CMS &amp; Version</span>
                  <span className="font-medium text-slate-900">
                    {activeProspect.siteAudit?.cms || 'Non analysé'}
                    {activeProspect.siteAudit?.cmsVersion
                      ? ` v${activeProspect.siteAudit.cmsVersion}`
                      : ''}
                    {activeProspect.siteAudit?.cmsOutdated ? ' (Obsolète)' : ''}
                  </span>
                </div>
                <div className="rounded-lg bg-white border border-slate-200 p-2">
                  <span className="text-slate-400 block">Score SEO &amp; Année</span>
                  <span className="font-mono font-medium text-slate-900 tabular-nums">
                    {activeProspect.siteAudit?.seoScore ?? 0}/100
                    {activeProspect.siteAudit?.siteYear
                      ? ` · ${activeProspect.siteAudit.siteYear}`
                      : ''}
                  </span>
                </div>
                <div className="rounded-lg bg-white border border-slate-200 p-2">
                  <span className="text-slate-400 block">Réseaux &amp; LinkedIn</span>
                  <span className="font-medium text-slate-900">
                    {activeProspect.siteAudit?.socialActivity || 'inconnu'}
                    {activeProspect.siteAudit?.linkedinDetails
                      ? ` (${activeProspect.siteAudit.linkedinDetails})`
                      : ''}
                  </span>
                </div>
                <div className="rounded-lg bg-white border border-slate-200 p-2">
                  <span className="text-slate-400 block">Avis Google Maps</span>
                  <span className="font-mono font-medium text-slate-900 tabular-nums">
                    {activeProspect.rating > 0
                      ? `${activeProspect.rating.toFixed(1)}/5 (${activeProspect.reviewCount})`
                      : 'Non renseigné'}
                  </span>
                </div>
              </div>

              {activeProspect.scoring?.reasons && activeProspect.scoring.reasons.length > 0 && (
                <ul className="space-y-1 text-[11px] text-slate-600">
                  {activeProspect.scoring.reasons.map((r, i) => (
                    <li key={i}>• {r}</li>
                  ))}
                </ul>
              )}

              {activeProspect.siteAudit?.seoIssues && activeProspect.siteAudit.seoIssues.length > 0 && (
                <div className="border-t border-slate-200 pt-2">
                  <p className="text-[11px] font-semibold text-slate-700 mb-1">
                    Points faibles SEO détectés :
                  </p>
                  <p className="text-[11px] text-slate-600">
                    {activeProspect.siteAudit.seoIssues.join(' · ')}
                  </p>
                </div>
              )}
            </div>

            {activeProspect.siteSummary && (
              <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-xs font-semibold text-slate-700">Contexte extrait du site</p>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  {activeProspect.siteSummary}
                </p>
              </div>
            )}

            <form onSubmit={handleSaveDetail} className="mt-5 space-y-3.5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">E-mail principal</label>
                  <input
                    type="email"
                    value={editDraft.email ?? ''}
                    onChange={(e) => setEditDraft({ ...editDraft, email: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Statut CRM</label>
                  <select
                    value={editDraft.status ?? 'nouveau'}
                    disabled={activeProspect.status === 'desinscrit'}
                    onChange={(e) =>
                      setEditDraft({ ...editDraft, status: e.target.value as ProspectStatus })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                  >
                    {Object.entries(STATUS_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Téléphone</label>
                  <input
                    type="text"
                    value={editDraft.phone ?? ''}
                    onChange={(e) => setEditDraft({ ...editDraft, phone: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Lien WhatsApp</label>
                  <input
                    type="text"
                    value={editDraft.whatsapp ?? ''}
                    onChange={(e) => setEditDraft({ ...editDraft, whatsapp: e.target.value })}
                    placeholder="https://wa.me/336..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">LinkedIn</label>
                  <input
                    type="text"
                    value={editDraft.linkedin ?? ''}
                    onChange={(e) => setEditDraft({ ...editDraft, linkedin: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Abonnés réseaux (manuel/croisé)</label>
                  <input
                    type="number"
                    min={0}
                    value={editSocialFollowers}
                    onChange={(e) => setEditSocialFollowers(Number(e.target.value) || 0)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-mono tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Instagram</label>
                  <input
                    type="text"
                    value={editDraft.instagram ?? ''}
                    onChange={(e) => setEditDraft({ ...editDraft, instagram: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Facebook</label>
                  <input
                    type="text"
                    value={editDraft.facebook ?? ''}
                    onChange={(e) => setEditDraft({ ...editDraft, facebook: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Notes</label>
                <textarea
                  rows={3}
                  value={editDraft.notes ?? ''}
                  onChange={(e) => setEditDraft({ ...editDraft, notes: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              {activeProspect.status === 'desinscrit' ? (
                <p className="text-xs text-red-700">
                  Ce prospect est désinscrit et verrouillé contre toute modification ou relance.
                </p>
              ) : (
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setActiveProspect(null)}
                    className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700"
                  >
                    Fermer
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
                  >
                    Enregistrer
                  </button>
                </div>
              )}
            </form>
          </div>
        </div>
      )}

      {/* Add Manual Prospect Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <h3 className="text-base font-semibold text-slate-900">Ajouter un prospect</h3>
            <form onSubmit={handleAddManual} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Entreprise *</label>
                <input
                  type="text"
                  required
                  value={newCompany}
                  onChange={(e) => setNewCompany(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">E-mail</label>
                  <input
                    type="email"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Téléphone</label>
                  <input
                    type="text"
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Ville</label>
                  <input
                    type="text"
                    value={newCity}
                    onChange={(e) => setNewCity(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Catégorie</label>
                  <input
                    type="text"
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Site web</label>
                <input
                  type="url"
                  value={newWebsite}
                  onChange={(e) => setNewWebsite(e.target.value)}
                  placeholder="https://..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
                >
                  Créer
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
