import React, { useState, useEffect } from 'react';
import {
  Plus,
  Trash2,
  ShieldCheck,
  Sparkles,
  Clock,
  Mail,
  MessageCircle,
  Linkedin,
  Save,
  Loader2,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import {
  GeneratedOutreach,
  OutreachTone,
  Prospect,
  Sequence,
  SequenceChannel,
  SequenceStep,
} from '../types';
import {
  buildDefaultSequence,
  createSequenceDoc,
  deleteSequenceDoc,
  updateSequenceDoc,
} from '../lib/firestoreStore';
import { getIdToken } from '../lib/firebase';
import { computeLocalSpamScore } from '../lib/googleApis';

interface SequencesAutomationViewProps {
  userId: string;
  userName: string;
  sequences: Sequence[];
  prospects: Prospect[];
}

export const SequencesAutomationView: React.FC<SequencesAutomationViewProps> = ({
  userId,
  userName,
  sequences,
  prospects,
}) => {
  const [selectedId, setSelectedId] = useState<string>('');
  const [draft, setDraft] = useState<Omit<Sequence, 'id' | 'ownerId'>>(() =>
    buildDefaultSequence(userName)
  );
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  // AI Test Studio state
  const [testProspectId, setTestProspectId] = useState<string>('');
  const [testStepIndex, setTestStepIndex] = useState<number>(0);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatedPreview, setGeneratedPreview] = useState<GeneratedOutreach | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  useEffect(() => {
    if (sequences.length > 0 && !selectedId) {
      setSelectedId(sequences[0].id);
      const { id: _id, ownerId: _ownerId, ...rest } = sequences[0];
      setDraft(rest);
    }
  }, [sequences, selectedId]);

  useEffect(() => {
    if (prospects.length > 0 && !testProspectId) {
      setTestProspectId(prospects[0].id);
    }
  }, [prospects, testProspectId]);

  const handleSelectSequence = (seq: Sequence) => {
    setSelectedId(seq.id);
    const { id: _id, ownerId: _ownerId, ...rest } = seq;
    setDraft(rest);
    setSaveMessage(null);
    setGeneratedPreview(null);
  };

  const handleCreateNew = async () => {
    setIsSaving(true);
    try {
      const fresh = buildDefaultSequence(userName);
      fresh.name = `Campagne ${sequences.length + 1}`;
      const newId = await createSequenceDoc(userId, fresh);
      setSelectedId(newId);
      setDraft(fresh);
      setSaveMessage('Nouvelle séquence créée.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setSaveMessage(null);
    try {
      if (selectedId && sequences.some((s) => s.id === selectedId)) {
        await updateSequenceDoc(selectedId, draft);
        setSaveMessage('Séquence et paramètres anti-spam enregistrés.');
      } else {
        const newId = await createSequenceDoc(userId, draft);
        setSelectedId(newId);
        setSaveMessage('Séquence créée et enregistrée.');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedId) return;
    await deleteSequenceDoc(selectedId);
    setSelectedId('');
    setDraft(buildDefaultSequence(userName));
    setSaveMessage('Séquence supprimée.');
  };

  const addStep = () => {
    if (draft.steps.length >= 10) return;
    const nextNum = draft.steps.length + 1;
    const nextStep: SequenceStep = {
      id: `step_${Date.now()}`,
      stepNumber: nextNum,
      channel: 'gmail',
      delayDays: 3,
      condition: 'if_no_reply',
      useAiPersonalization: true,
      objective: `Relance #${nextNum - 1} orientée résultat concret.`,
      subjectTemplate: `Re: Question rapide pour {{entreprise}}`,
      bodyTemplate: `Bonjour,\n\nJe reviens vers vous au sujet de {{entreprise}}. Est-ce un sujet prioritaire ce trimestre ?`,
    };
    setDraft({ ...draft, steps: [...draft.steps, nextStep] });
  };

  const updateStep = (idx: number, patch: Partial<SequenceStep>) => {
    const nextSteps = draft.steps.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    setDraft({ ...draft, steps: nextSteps });
  };

  const removeStep = (idx: number) => {
    if (draft.steps.length <= 1) return;
    const filtered = draft.steps
      .filter((_, i) => i !== idx)
      .map((s, i) => ({ ...s, stepNumber: i + 1 }));
    setDraft({ ...draft, steps: filtered });
  };

  const handleGenerateAiPreview = async () => {
    const prospect = prospects.find((p) => p.id === testProspectId);
    if (!prospect) {
      setAiError('Ajoutez au moins un prospect dans le CRM pour tester la génération IA.');
      return;
    }
    const step = draft.steps[testStepIndex] || draft.steps[0];
    setIsGenerating(true);
    setAiError(null);

    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Authentification requise.');
      const res = await fetch('/api/ai/generate-email', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          prospect: {
            companyName: prospect.companyName,
            category: prospect.category,
            city: prospect.city,
            rating: prospect.rating,
            reviewCount: prospect.reviewCount,
            website: prospect.website,
            siteSummary: prospect.siteSummary,
            siteAudit: prospect.siteAudit,
            scoring: prospect.scoring,
            openData: prospect.openData,
          },
          offerContext: draft.offerContext,
          senderName: draft.senderName,
          senderRole: draft.senderRole,
          tone: draft.tone,
          stepNumber: step.stepNumber,
          stepObjective: step.objective,
          includeUnsubscribe: draft.includeUnsubscribe,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erreur IA');
      setGeneratedPreview(data as GeneratedOutreach);
    } catch (err: unknown) {
      setAiError(err instanceof Error ? err.message : 'Erreur lors de la génération.');
    } finally {
      setIsGenerating(false);
    }
  };

  const effectiveDailyLimit = draft.warmupEnabled
    ? Math.min(draft.dailyQuota, 25)
    : draft.dailyQuota;

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      {/* Left Sidebar: Sequences List */}
      <div className="lg:col-span-3 space-y-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">Séquences</h2>
            <button
              type="button"
              onClick={handleCreateNew}
              disabled={isSaving}
              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              Créer
            </button>
          </div>

          <div className="mt-3 space-y-1.5">
            {sequences.length === 0 ? (
              <p className="text-xs text-slate-500 py-3">
                Aucune séquence enregistrée. Personnalisez ce modèle et cliquez sur Enregistrer.
              </p>
            ) : (
              sequences.map((seq) => {
                const isSelected = seq.id === selectedId;
                return (
                  <button
                    key={seq.id}
                    type="button"
                    onClick={() => handleSelectSequence(seq)}
                    className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      isSelected
                        ? 'border-blue-300 bg-blue-50/70 text-slate-900'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <p className="truncate text-xs font-semibold">{seq.name}</p>
                    <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                      {seq.steps.length} étape(s) · Max {seq.dailyQuota}/jour
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Gmail Deliverability Summary Card */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            <span>Bouclier Anti-Spam Gmail</span>
          </div>
          <dl className="space-y-1.5 text-xs">
            <div className="flex justify-between">
              <dt className="text-slate-500">Cadence effective</dt>
              <dd className="font-mono font-medium text-slate-900 tabular-nums">
                {effectiveDailyLimit} / jour
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Espacement aléatoire</dt>
              <dd className="font-mono font-medium text-slate-900 tabular-nums">
                {draft.minDelaySec}s – {draft.maxDelaySec}s
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Plafond horaire</dt>
              <dd className="font-mono font-medium text-slate-900 tabular-nums">
                {draft.hourlyCap} / heure
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Arrêt sur réponse</dt>
              <dd className="font-medium text-emerald-700">
                {draft.stopOnReply ? 'Actif' : 'Inactif'}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      {/* Main Sequence & Automation Editor */}
      <form onSubmit={handleSave} className="lg:col-span-9 space-y-5">
        {/* Header & Offer Context */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900">
              Configuration de la séquence &amp; personnalisation IA
            </h2>
            <div className="flex items-center gap-2">
              {selectedId && (
                <button
                  type="button"
                  onClick={handleDelete}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap shrink-0"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Supprimer
                </button>
              )}
              <button
                type="submit"
                disabled={isSaving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                Enregistrer
              </button>
            </div>
          </div>

          {saveMessage && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span>{saveMessage}</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Nom de la campagne</label>
              <input
                type="text"
                required
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Nom &amp; rôle expéditeur</label>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={draft.senderName}
                  onChange={(e) => setDraft({ ...draft, senderName: e.target.value })}
                  placeholder="Prénom Nom"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
                />
                <input
                  type="text"
                  value={draft.senderRole}
                  onChange={(e) => setDraft({ ...draft, senderRole: e.target.value })}
                  placeholder="Rôle"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Ton rédactionnel IA</label>
              <select
                value={draft.tone}
                onChange={(e) => setDraft({ ...draft, tone: e.target.value as OutreachTone })}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
              >
                <option value="professionnel">Professionnel &amp; sobre</option>
                <option value="chaleureux">Chaleureux &amp; humain</option>
                <option value="direct">Direct &amp; orienté ROI</option>
                <option value="consultatif">Consultatif / Audit</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Proposition de valeur (utilisée par l’IA pour adapter chaque message au prospect)
            </label>
            <textarea
              rows={2}
              value={draft.offerContext}
              onChange={(e) => setDraft({ ...draft, offerContext: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>

        {/* Brevo-Style Anti-Spam & Gmail Quota Engine */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">
            Règles de délivrabilité, quotas Gmail &amp; anti-spam
          </h3>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Quota / jour</label>
              <input
                type="number"
                min={1}
                max={450}
                value={draft.dailyQuota}
                onChange={(e) => setDraft({ ...draft, dailyQuota: Number(e.target.value) || 1 })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Max / heure</label>
              <input
                type="number"
                min={1}
                max={80}
                value={draft.hourlyCap}
                onChange={(e) => setDraft({ ...draft, hourlyCap: Number(e.target.value) || 1 })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Délai min (s)</label>
              <input
                type="number"
                min={5}
                max={600}
                value={draft.minDelaySec}
                onChange={(e) => setDraft({ ...draft, minDelaySec: Number(e.target.value) || 15 })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Délai max (s)</label>
              <input
                type="number"
                min={10}
                max={900}
                value={draft.maxDelaySec}
                onChange={(e) => setDraft({ ...draft, maxDelaySec: Number(e.target.value) || 60 })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Début fenêtre</label>
              <input
                type="time"
                value={draft.sendWindowStart}
                onChange={(e) => setDraft({ ...draft, sendWindowStart: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Fin fenêtre</label>
              <input
                type="time"
                value={draft.sendWindowEnd}
                onChange={(e) => setDraft({ ...draft, sendWindowEnd: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.warmupEnabled}
                onChange={(e) => setDraft({ ...draft, warmupEnabled: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              Mode Warm-up (plafond 25/j)
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.stopOnReply}
                onChange={(e) => setDraft({ ...draft, stopOnReply: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              Stopper si réponse Gmail
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.plainTextMode}
                onChange={(e) => setDraft({ ...draft, plainTextMode: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              Texte brut (boîte principale)
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.includeUnsubscribe}
                onChange={(e) => setDraft({ ...draft, includeUnsubscribe: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              Phrase de sortie polie
            </label>
          </div>
        </div>

        {/* Multi-Step Sequence Flow Builder */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Scénario d’automation &amp; relances multi-canaux
              </h3>
              <p className="text-xs text-slate-500">
                Variables disponibles : {'{{entreprise}}'}, {'{{ville}}'}, {'{{categorie}}'}
              </p>
            </div>
            <button
              type="button"
              onClick={addStep}
              disabled={draft.steps.length >= 10}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              Ajouter une étape
            </button>
          </div>

          <div className="space-y-4">
            {draft.steps.map((step, idx) => {
              const spamCheck = computeLocalSpamScore(
                step.subjectTemplate,
                step.bodyTemplate,
                draft.includeUnsubscribe
              );

              return (
                <div
                  key={step.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-xs font-bold text-slate-900 tabular-nums">
                        Étape {step.stepNumber}
                      </span>
                      <select
                        value={step.channel}
                        onChange={(e) =>
                          updateStep(idx, { channel: e.target.value as SequenceChannel })
                        }
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800"
                      >
                        <option value="gmail">E-mail Gmail</option>
                        <option value="whatsapp">Tâche WhatsApp</option>
                        <option value="linkedin">Message LinkedIn</option>
                      </select>

                      {idx > 0 && (
                        <div className="flex items-center gap-1.5 text-xs text-slate-600">
                          <Clock className="h-3.5 w-3.5 text-slate-400" />
                          <span>Attendre</span>
                          <input
                            type="number"
                            min={1}
                            max={30}
                            value={step.delayDays}
                            onChange={(e) =>
                              updateStep(idx, { delayDays: Number(e.target.value) || 1 })
                            }
                            className="w-14 rounded border border-slate-300 bg-white px-2 py-0.5 text-xs font-mono tabular-nums"
                          />
                          <span>jour(s)</span>
                          <select
                            value={step.condition}
                            onChange={(e) =>
                              updateStep(idx, {
                                condition: e.target.value as SequenceStep['condition'],
                              })
                            }
                            className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs"
                          >
                            <option value="if_no_reply">si aucune réponse</option>
                            <option value="always">toujours exécuter</option>
                          </select>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-3">
                      <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={step.useAiPersonalization}
                          onChange={(e) =>
                            updateStep(idx, { useAiPersonalization: e.target.checked })
                          }
                          className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                        />
                        Personnalisation IA
                      </label>
                      {draft.steps.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeStep(idx)}
                          className="text-xs text-red-600 hover:text-red-700"
                        >
                          Retirer
                        </button>
                      )}
                    </div>
                  </div>

                  {step.useAiPersonalization ? (
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Consigne / objectif pour l’IA à cette étape
                      </label>
                      <input
                        type="text"
                        value={step.objective}
                        onChange={(e) => updateStep(idx, { objective: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                      />
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {step.channel === 'gmail' && (
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">
                            Modèle d’objet
                          </label>
                          <input
                            type="text"
                            value={step.subjectTemplate}
                            onChange={(e) => updateStep(idx, { subjectTemplate: e.target.value })}
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                          />
                        </div>
                      )}
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Modèle de message
                        </label>
                        <textarea
                          rows={3}
                          value={step.bodyTemplate}
                          onChange={(e) => updateStep(idx, { bodyTemplate: e.target.value })}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        />
                      </div>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        Score délivrabilité du modèle :{' '}
                        <span
                          className={`font-semibold ${
                            spamCheck.score >= 85
                              ? 'text-emerald-700'
                              : spamCheck.score >= 65
                              ? 'text-amber-700'
                              : 'text-red-700'
                          }`}
                        >
                          {spamCheck.score}/100
                        </span>
                        {spamCheck.warnings.length > 0 && ` · ${spamCheck.warnings[0]}`}
                      </p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* AI Test & Anti-Spam Preview Studio */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Studio de test IA &amp; score anti-spam
              </h3>
              <p className="text-xs text-slate-500">
                Simulez le rendu exact généré par l’IA pour un prospect de votre base CRM.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={testProspectId}
                onChange={(e) => setTestProspectId(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800 max-w-[210px]"
              >
                {prospects.length === 0 ? (
                  <option value="">Aucun prospect</option>
                ) : (
                  prospects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.companyName}
                    </option>
                  ))
                )}
              </select>
              <select
                value={testStepIndex}
                onChange={(e) => setTestStepIndex(Number(e.target.value))}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              >
                {draft.steps.map((s, idx) => (
                  <option key={s.id} value={idx}>
                    Étape {s.stepNumber} ({s.channel})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={isGenerating || prospects.length === 0}
                onClick={handleGenerateAiPreview}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {isGenerating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                Générer aperçu IA
              </button>
            </div>
          </div>

          {aiError && (
            <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{aiError}</span>
            </div>
          )}

          {generatedPreview && (
            <div className="grid grid-cols-1 gap-4 pt-2 lg:grid-cols-12">
              <div className="lg:col-span-7 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                    <Mail className="h-3.5 w-3.5 text-blue-600" />
                    Aperçu Gmail
                  </span>
                  <span
                    className={`text-xs font-mono font-semibold tabular-nums ${
                      generatedPreview.spamScore >= 85
                        ? 'text-emerald-700'
                        : generatedPreview.spamScore >= 65
                        ? 'text-amber-700'
                        : 'text-red-700'
                    }`}
                  >
                    Délivrabilité {generatedPreview.spamScore}/100
                  </span>
                </div>
                <p className="text-xs font-semibold text-slate-900">
                  Objet : {generatedPreview.subject}
                </p>
                <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-700">
                  {generatedPreview.body}
                </p>
                {generatedPreview.personalizationAngle && (
                  <p className="border-t border-slate-200 pt-2 text-[11px] text-slate-500">
                    Angle choisi : {generatedPreview.personalizationAngle}
                  </p>
                )}
                {generatedPreview.spamWarnings.length > 0 && (
                  <ul className="space-y-1 text-[11px] text-amber-800">
                    {generatedPreview.spamWarnings.map((w, i) => (
                      <li key={i}>• {w}</li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="lg:col-span-5 space-y-3">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                  <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                    <MessageCircle className="h-3.5 w-3.5" />
                    Variante WhatsApp
                  </p>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-700">
                    {generatedPreview.whatsappMessage}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                  <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-800">
                    <Linkedin className="h-3.5 w-3.5" />
                    Variante LinkedIn
                  </p>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-700">
                    {generatedPreview.linkedinMessage}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      </form>
    </div>
  );
};
