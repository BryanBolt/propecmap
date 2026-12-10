import React, { useState, useMemo, useEffect } from 'react';
import {
  Target,
  Plus,
  Trash2,
  Save,
  RefreshCw,
  CheckCircle2,
  Loader2,
  SlidersHorizontal,
  Package,
  ArrowRight,
} from 'lucide-react';
import {
  BusinessProduct,
  BusinessProfile,
  ProductTrigger,
  Prospect,
  ScoringWeights,
  WorkspaceSetting,
} from '../types';
import {
  computeProspectScore,
  DEFAULT_BUSINESS_PROFILE,
  getActiveBusinessProfile,
  TRIGGER_LABELS,
} from '../lib/scoringEngine';
import {
  saveWorkspaceSetting,
  updateProspectEnrichmentOrProfile,
} from '../lib/firestoreStore';

interface BusinessScoringViewProps {
  userId: string;
  prospects: Prospect[];
  settings: WorkspaceSetting | null;
  onGoToCrm: () => void;
}

const ALL_TRIGGERS = Object.keys(TRIGGER_LABELS) as ProductTrigger[];

const WEIGHT_LABELS: Array<{ key: keyof ScoringWeights; label: string; hint: string }> = [
  {
    key: 'cmsOutdated',
    label: 'CMS & version obsolète',
    hint: 'WordPress/PrestaShop/Joomla ancien, PHP < 8 ou absence de site',
  },
  {
    key: 'seoWeakness',
    label: 'Score SEO technique faible',
    hint: 'Balises manquantes, absence HTTPS/Sitemap, lenteur serveur',
  },
  {
    key: 'siteAge',
    label: 'Ancienneté / date du site',
    hint: 'Copyright daté ou absence de mise à jour visible depuis >= 3 ans',
  },
  {
    key: 'reputationOpp',
    label: 'Peu d’avis ou note faible',
    hint: 'Moins de 15 avis Google Maps ou note inférieure à 4,0/5',
  },
  {
    key: 'socialCross',
    label: 'Croisement LinkedIn & Réseaux',
    hint: 'Présence, activité éditoriale et volume d’abonnés détectés',
  },
];

export const BusinessScoringView: React.FC<BusinessScoringViewProps> = ({
  userId,
  prospects,
  settings,
  onGoToCrm,
}) => {
  const [profile, setProfile] = useState<BusinessProfile>(() =>
    getActiveBusinessProfile(settings?.businessProfile)
  );
  const [isSaving, setIsSaving] = useState(false);
  const [isRecalculating, setIsRecalculating] = useState(false);
  const [recalcProgress, setRecalcProgress] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (settings?.businessProfile) {
      setProfile(getActiveBusinessProfile(settings.businessProfile));
    }
  }, [settings?.businessProfile]);

  const totalWeights =
    profile.scoringWeights.cmsOutdated +
    profile.scoringWeights.seoWeakness +
    profile.scoringWeights.socialCross +
    profile.scoringWeights.reputationOpp +
    profile.scoringWeights.siteAge;

  const handleWeightChange = (key: keyof ScoringWeights, value: number) => {
    setProfile((prev) => ({
      ...prev,
      scoringWeights: {
        ...prev.scoringWeights,
        [key]: Math.max(0, Math.min(40, value)),
      },
    }));
  };

  const handleAddProduct = () => {
    if (profile.products.length >= 10) return;
    const newProd: BusinessProduct = {
      id: `prod_${Date.now()}`,
      name: 'Nouvelle offre / produit',
      pitch: 'Décrivez la valeur apportée au prospect lorsque ces signaux sont détectés.',
      triggers: ['low_seo'],
      priorityBonus: 10,
    };
    setProfile((prev) => ({
      ...prev,
      products: [...prev.products, newProd],
    }));
  };

  const handleUpdateProduct = (idx: number, patch: Partial<BusinessProduct>) => {
    setProfile((prev) => ({
      ...prev,
      products: prev.products.map((prod, i) => (i === idx ? { ...prod, ...patch } : prod)),
    }));
  };

  const handleToggleProductTrigger = (idx: number, trigger: ProductTrigger) => {
    const current = profile.products[idx]?.triggers || [];
    const exists = current.includes(trigger);
    const next = exists ? current.filter((t) => t !== trigger) : [...current, trigger];
    handleUpdateProduct(idx, { triggers: next });
  };

  const handleRemoveProduct = (idx: number) => {
    if (profile.products.length <= 1) return;
    setProfile((prev) => ({
      ...prev,
      products: prev.products.filter((_, i) => i !== idx),
    }));
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setFeedback(null);
    try {
      await saveWorkspaceSetting(userId, settings, { businessProfile: profile });
      setFeedback('Profil business, offres et pondérations de scoring enregistrés.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveAndRecalculate = async () => {
    setIsRecalculating(true);
    setFeedback(null);
    try {
      await saveWorkspaceSetting(userId, settings, { businessProfile: profile });
      let hotCount = 0;
      for (let i = 0; i < prospects.length; i++) {
        const p = prospects[i];
        setRecalcProgress(`Scoring (${i + 1}/${prospects.length}) : ${p.companyName}`);
        const scoring = computeProspectScore(p, profile);
        if (scoring.tier === 'chaud') hotCount++;
        await updateProspectEnrichmentOrProfile(p.id, { scoring });
      }
      setFeedback(
        `${prospects.length} prospect(s) recalculé(s) : ${hotCount} lead(s) chaud(s) (>= 70/100).`
      );
    } finally {
      setIsRecalculating(false);
      setRecalcProgress('');
    }
  };

  const handleResetDefaults = () => {
    setProfile(DEFAULT_BUSINESS_PROFILE);
    setFeedback('Modèle par défaut restauré (pensez à enregistrer).');
  };

  // Live preview ranking using current unsaved/saved form profile
  const livePreviewProspects = useMemo(() => {
    return prospects
      .map((p) => ({
        prospect: p,
        preview: computeProspectScore(p, profile),
      }))
      .sort((a, b) => b.preview.score - a.preview.score)
      .slice(0, 12);
  }, [prospects, profile]);

  const hotPreviewCount = useMemo(
    () => prospects.filter((p) => computeProspectScore(p, profile).tier === 'chaud').length,
    [prospects, profile]
  );

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 text-blue-700">
            <Target className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Moteur de scoring automatique Business &amp; Produits
            </h2>
            <p className="text-xs text-slate-500">
              Note chaque prospect sur 100 selon son CMS, SEO, ancienneté, avis Google Maps, LinkedIn/réseaux et vos offres.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleResetDefaults}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Réinitialiser
          </button>
          <button
            type="button"
            disabled={isRecalculating || prospects.length === 0}
            onClick={handleSaveAndRecalculate}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {isRecalculating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Recalculer tous les scores ({prospects.length})
          </button>
        </div>
      </div>

      {(feedback || isRecalculating) && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900">
          <div className="flex items-center gap-2">
            {isRecalculating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />
            )}
            <span>{isRecalculating ? recalcProgress : feedback}</span>
          </div>
          {!isRecalculating && (
            <button
              type="button"
              onClick={onGoToCrm}
              className="inline-flex items-center gap-1 font-semibold text-emerald-900 hover:underline whitespace-nowrap shrink-0"
            >
              Voir le classement CRM
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      <form onSubmit={handleSaveProfile} className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Column: Business Profile + Scoring Weights */}
        <div className="lg:col-span-5 space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">
              1. Identité de votre business &amp; ciblage
            </h3>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Nom de votre entreprise / agence
              </label>
              <input
                type="text"
                value={profile.businessName}
                onChange={(e) => setProfile({ ...profile, businessName: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Positionnement &amp; proposition de valeur globale
              </label>
              <textarea
                rows={3}
                value={profile.businessOffer}
                onChange={(e) => setProfile({ ...profile, businessOffer: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Secteurs prioritaires (+6 pts bonus, séparés par des virgules)
              </label>
              <input
                type="text"
                value={profile.targetSectors}
                onChange={(e) => setProfile({ ...profile, targetSectors: e.target.value })}
                placeholder="Ex. immobilier, restaurant, dentiste, avocat, plombier"
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                Logique de scoring LinkedIn &amp; Réseaux sociaux
              </label>
              <div className="grid grid-cols-1 gap-2">
                <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 p-2.5 cursor-pointer hover:bg-slate-50">
                  <input
                    type="radio"
                    name="socialMode"
                    checked={profile.socialMode === 'inactive_opportunity'}
                    onChange={() => setProfile({ ...profile, socialMode: 'inactive_opportunity' })}
                    className="mt-0.5 text-blue-600"
                  />
                  <div className="text-xs">
                    <p className="font-semibold text-slate-900">
                      Opportunité digitale (réseaux absents/inactifs = score élevé)
                    </p>
                    <p className="text-slate-500">
                      Idéal si vous vendez du social media, du SEO ou de l’acquisition.
                    </p>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 p-2.5 cursor-pointer hover:bg-slate-50">
                  <input
                    type="radio"
                    name="socialMode"
                    checked={profile.socialMode === 'active_bonus'}
                    onChange={() => setProfile({ ...profile, socialMode: 'active_bonus' })}
                    className="mt-0.5 text-blue-600"
                  />
                  <div className="text-xs">
                    <p className="font-semibold text-slate-900">
                      Maturité / abonnés actifs (réseaux actifs = score élevé)
                    </p>
                    <p className="text-slate-500">
                      Idéal si vous ciblez des entreprises déjà actives avec budget marketing.
                    </p>
                  </div>
                </label>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 text-slate-600" />
                <h3 className="text-sm font-semibold text-slate-900">
                  2. Pondération des 5 critères
                </h3>
              </div>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                Total poids : {totalWeights}
              </span>
            </div>

            <div className="space-y-3.5">
              {WEIGHT_LABELS.map((item) => {
                const val = profile.scoringWeights[item.key];
                return (
                  <div key={item.key} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-800">{item.label}</span>
                      <span className="font-mono font-semibold text-blue-700 tabular-nums">
                        {val} / 40
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={40}
                      value={val}
                      onChange={(e) => handleWeightChange(item.key, Number(e.target.value))}
                      className="w-full accent-blue-600"
                    />
                    <p className="text-[11px] text-slate-500">{item.hint}</p>
                  </div>
                );
              })}
            </div>

            <button
              type="submit"
              disabled={isSaving}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Enregistrer la configuration
            </button>
          </div>
        </div>

        {/* Right Column: Products Catalog & Live Scoring Preview */}
        <div className="lg:col-span-7 space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Package className="h-4 w-4 text-blue-600" />
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    3. Vos produits &amp; offres (matching automatique)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Associez chaque produit aux signaux techniques détectés sur les sites et fiches Maps.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleAddProduct}
                disabled={profile.products.length >= 10}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                Ajouter une offre
              </button>
            </div>

            <div className="space-y-4">
              {profile.products.map((prod, idx) => (
                <div
                  key={prod.id}
                  className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <input
                      type="text"
                      value={prod.name}
                      onChange={(e) => handleUpdateProduct(idx, { name: e.target.value })}
                      className="flex-1 min-w-[200px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-900"
                    />
                    <div className="flex items-center gap-2">
                      <label className="text-xs text-slate-600 whitespace-nowrap">
                        Bonus fit :
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={25}
                        value={prod.priorityBonus}
                        onChange={(e) =>
                          handleUpdateProduct(idx, {
                            priorityBonus: Math.max(0, Math.min(25, Number(e.target.value) || 0)),
                          })
                        }
                        className="w-16 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-mono tabular-nums"
                      />
                      {profile.products.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveProduct(idx)}
                          className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          aria-label="Supprimer cette offre"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  <input
                    type="text"
                    value={prod.pitch}
                    onChange={(e) => handleUpdateProduct(idx, { pitch: e.target.value })}
                    placeholder="Argumentaire court pour cette offre..."
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-700"
                  />

                  <div>
                    <p className="text-[11px] font-medium text-slate-600 mb-1.5">
                      Signaux déclencheurs :
                    </p>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 md:grid-cols-3">
                      {ALL_TRIGGERS.map((trg) => {
                        const active = prod.triggers.includes(trg);
                        return (
                          <label
                            key={trg}
                            className={`flex items-center gap-1.5 rounded border px-2 py-1 text-[11px] cursor-pointer ${
                              active
                                ? 'border-blue-300 bg-blue-50 text-blue-900 font-medium'
                                : 'border-slate-200 bg-white text-slate-600'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={active}
                              onChange={() => handleToggleProductTrigger(idx, trg)}
                              className="h-3 w-3 rounded border-slate-300 text-blue-600"
                            />
                            <span className="truncate">{TRIGGER_LABELS[trg]}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Live Ranked Preview */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Simulation en direct sur votre base CRM
                </h3>
                <p className="text-xs text-slate-500">
                  {hotPreviewCount} lead(s) chaud(s) (&gt;= 70/100) détecté(s) avec ces réglages.
                </p>
              </div>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                Top {livePreviewProspects.length}
              </span>
            </div>

            {livePreviewProspects.length === 0 ? (
              <div className="px-6 py-8 text-center text-xs text-slate-500">
                Importez des prospects depuis Google Maps puis lancez l’enrichissement pour voir le classement automatique.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {livePreviewProspects.map(({ prospect: p, preview }) => {
                  const scoreColor =
                    preview.score >= 70
                      ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                      : preview.score >= 45
                      ? 'text-amber-700 bg-amber-50 border-amber-200'
                      : 'text-slate-600 bg-slate-100 border-slate-200';
                  return (
                    <div key={p.id} className="px-4 py-3 flex items-start justify-between gap-4">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900 truncate">
                            {p.companyName}
                          </span>
                          <span className="text-xs text-slate-500">{p.city}</span>
                          {p.siteAudit?.cms && (
                            <span className="text-[11px] font-mono text-slate-600">
                              · {p.siteAudit.cms}
                              {p.siteAudit.cmsVersion ? ` ${p.siteAudit.cmsVersion}` : ''}
                            </span>
                          )}
                          {p.enriched && p.website && (
                            <span className="text-[11px] font-mono text-slate-600">
                              · SEO {p.siteAudit?.seoScore ?? 0}/100
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-medium text-blue-700">
                          Offre recommandée : {preview.matchedProduct}
                        </p>
                        {preview.reasons.length > 0 && (
                          <p className="text-[11px] text-slate-500 truncate">
                            {preview.reasons.slice(0, 3).join(' · ')}
                          </p>
                        )}
                      </div>
                      <div className="shrink-0 text-right">
                        <span
                          className={`inline-block rounded-lg border px-2.5 py-1 text-xs font-mono font-bold tabular-nums ${scoreColor}`}
                        >
                          {preview.score}/100
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </form>
    </div>
  );
};
