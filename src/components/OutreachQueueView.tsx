import React, { useState, useMemo, useRef } from 'react';
import {
  Send,
  FileEdit,
  RefreshCw,
  Sparkles,
  MessageCircle,
  Linkedin,
  Phone,
  ShieldAlert,
  Loader2,
  CheckCircle2,
  StopCircle,
  ExternalLink,
} from 'lucide-react';
import { Prospect, SendLog, Sequence, WorkspaceSetting } from '../types';
import { getAccessToken, getIdToken } from '../lib/firebase';
import {
  checkThreadForReply,
  computeLocalSpamScore,
  createGmailDraft,
  sendGmailMessage,
} from '../lib/googleApis';
import {
  createSendLogDoc,
  saveWorkspaceSetting,
  updateProspectSequenceProgress,
} from '../lib/firestoreStore';
import { ConfirmModal } from './ConfirmModal';

interface OutreachQueueViewProps {
  userId: string;
  userEmail: string;
  needsWorkspaceAuth: boolean;
  onRequestGoogleAuth: () => void;
  prospects: Prospect[];
  sequences: Sequence[];
  sendLogs: SendLog[];
  settings: WorkspaceSetting | null;
}

interface DraftMessage {
  prospectId: string;
  subject: string;
  body: string;
  whatsappMessage: string;
  linkedinMessage: string;
  spamScore: number;
  spamWarnings: string[];
}

function safeHref(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
}

function interpolateTemplate(tpl: string, p: Prospect): string {
  return tpl
    .replace(/\{\{entreprise\}\}/gi, p.companyName || '')
    .replace(/\{\{ville\}\}/gi, p.city || '')
    .replace(/\{\{categorie\}\}/gi, p.category || '')
    .replace(/\{\{dirigeant\}\}/gi, p.openData?.directorName || '');
}

export const OutreachQueueView: React.FC<OutreachQueueViewProps> = ({
  userId,
  userEmail,
  needsWorkspaceAuth,
  onRequestGoogleAuth,
  prospects,
  sequences,
  sendLogs,
  settings,
}) => {
  const [drafts, setDrafts] = useState<Record<string, DraftMessage>>({});
  const [isGeneratingBatch, setIsGeneratingBatch] = useState(false);
  const [isCheckingReplies, setIsCheckingReplies] = useState(false);
  const [isDispatching, setIsDispatching] = useState(false);
  const [dispatchStatus, setDispatchStatus] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const cancelDispatchRef = useRef(false);

  const [confirmAction, setConfirmAction] = useState<'send' | 'draft' | null>(null);

  const today = new Date().toISOString().slice(0, 10);
  const dailySent = settings?.dailySentDate === today ? settings.dailySentCount : 0;

  // Due prospects enrolled in a sequence
  const enrolledDue = useMemo(() => {
    const nowIso = new Date().toISOString();
    return prospects.filter((p) => {
      if (p.status !== 'en_sequence' && p.status !== 'envoye') return false;
      if (!p.sequenceId || p.currentStep <= 0) return false;
      const seq = sequences.find((s) => s.id === p.sequenceId);
      if (!seq) return false;
      const step = seq.steps.find((st) => st.stepNumber === p.currentStep);
      if (!step) return false;
      if (p.nextActionAt && p.nextActionAt > nowIso) return false;
      return true;
    });
  }, [prospects, sequences]);

  const emailQueue = useMemo(() => {
    return enrolledDue
      .filter((p) => {
        const seq = sequences.find((s) => s.id === p.sequenceId);
        const step = seq?.steps.find((st) => st.stepNumber === p.currentStep);
        return step?.channel === 'gmail' && Boolean(p.email);
      })
      .sort((a, b) => (b.scoring?.score ?? -1) - (a.scoring?.score ?? -1));
  }, [enrolledDue, sequences]);

  const multiChannelTasks = useMemo(() => {
    return enrolledDue.filter((p) => {
      const seq = sequences.find((s) => s.id === p.sequenceId);
      const step = seq?.steps.find((st) => st.stepNumber === p.currentStep);
      return step && (step.channel === 'whatsapp' || step.channel === 'linkedin');
    });
  }, [enrolledDue, sequences]);

  const activeSequence = sequences[0];
  const dailyLimit = activeSequence
    ? activeSequence.warmupEnabled
      ? Math.min(activeSequence.dailyQuota, 25)
      : activeSequence.dailyQuota
    : 35;

  const remainingQuota = Math.max(0, dailyLimit - dailySent);

  const handlePrepareMessages = async () => {
    const targets = [...emailQueue, ...multiChannelTasks];
    if (targets.length === 0) return;

    setIsGeneratingBatch(true);
    setErrorMsg(null);
    setFeedback(null);

    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Session expirée.');
      const nextDrafts: Record<string, DraftMessage> = { ...drafts };

      for (const p of targets) {
        const seq = sequences.find((s) => s.id === p.sequenceId);
        const step = seq?.steps.find((st) => st.stepNumber === p.currentStep);
        if (!seq || !step) continue;

        if (step.useAiPersonalization) {
          const res = await fetch('/api/ai/generate-email', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({
              prospect: {
                companyName: p.companyName,
                category: p.category,
                city: p.city,
                rating: p.rating,
                reviewCount: p.reviewCount,
                website: p.website,
                siteSummary: p.siteSummary,
                siteAudit: p.siteAudit,
                scoring: p.scoring,
                openData: p.openData,
              },
              offerContext: seq.offerContext,
              senderName: seq.senderName,
              senderRole: seq.senderRole,
              tone: seq.tone,
              stepNumber: step.stepNumber,
              stepObjective: step.objective,
              includeUnsubscribe: seq.includeUnsubscribe,
            }),
          });
          if (res.ok) {
            const aiData = await res.json();
            const sig = settings?.senderSignature ? `\n\n${settings.senderSignature}` : '';
            nextDrafts[p.id] = {
              prospectId: p.id,
              subject: aiData.subject,
              body: `${aiData.body}${sig}`,
              whatsappMessage: aiData.whatsappMessage || '',
              linkedinMessage: aiData.linkedinMessage || '',
              spamScore: aiData.spamScore ?? 90,
              spamWarnings: aiData.spamWarnings ?? [],
            };
          }
        } else {
          const subject = interpolateTemplate(step.subjectTemplate, p);
          const body = interpolateTemplate(step.bodyTemplate, p);
          const check = computeLocalSpamScore(subject, body, seq.includeUnsubscribe);
          nextDrafts[p.id] = {
            prospectId: p.id,
            subject,
            body,
            whatsappMessage: body,
            linkedinMessage: body,
            spamScore: check.score,
            spamWarnings: check.warnings,
          };
        }
      }

      setDrafts(nextDrafts);
      setFeedback(`${Object.keys(nextDrafts).length} message(s) personnalisé(s) prêt(s) pour relecture.`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur de génération.');
    } finally {
      setIsGeneratingBatch(false);
    }
  };

  const handleCheckGmailReplies = async () => {
    const token = await getAccessToken();
    if (!token) {
      onRequestGoogleAuth();
      return;
    }

    const withThreads = prospects.filter(
      (p) => p.gmailThreadId && p.status !== 'repondu' && p.status !== 'desinscrit'
    );
    if (withThreads.length === 0) {
      setFeedback('Aucun fil Gmail actif à vérifier.');
      return;
    }

    setIsCheckingReplies(true);
    setErrorMsg(null);
    let repliesCount = 0;

    try {
      for (const p of withThreads) {
        const res = await checkThreadForReply(token, p.gmailThreadId, userEmail);
        if (res.hasReply) {
          repliesCount++;
          await updateProspectSequenceProgress(p.id, {
            status: 'repondu',
            nextActionAt: '',
            notes: p.notes
              ? `${p.notes}\n[Réponse Gmail détectée] ${res.lastSnippet}`
              : `[Réponse Gmail détectée] ${res.lastSnippet}`,
          });
          await createSendLogDoc(userId, {
            prospectId: p.id,
            prospectName: p.companyName,
            recipientEmail: p.email,
            channel: 'gmail',
            sequenceId: p.sequenceId,
            stepNumber: p.currentStep,
            subject: 'Réponse reçue (arrêt séquence)',
            bodyPreview: res.lastSnippet,
            gmailMessageId: p.gmailMessageId,
            gmailThreadId: p.gmailThreadId,
            status: 'replied',
            spamScore: 100,
            sentAt: new Date().toISOString(),
          });
        }
      }
      setFeedback(
        repliesCount > 0
          ? `${repliesCount} réponse(s) détectée(s) sur Gmail : les relances automatiques ont été stoppées.`
          : 'Aucune nouvelle réponse détectée sur les fils Gmail suivis.'
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur lors de la lecture Gmail.');
    } finally {
      setIsCheckingReplies(false);
    }
  };

  const executeBatchGmail = async (mode: 'send' | 'draft') => {
    setConfirmAction(null);
    const token = await getAccessToken();
    if (!token) {
      onRequestGoogleAuth();
      return;
    }

    const readyItems = emailQueue.filter((p) => drafts[p.id]);
    if (readyItems.length === 0) {
      setErrorMsg('Générez d’abord les messages personnalisés avant l’envoi.');
      return;
    }

    if (mode === 'send' && remainingQuota <= 0) {
      setErrorMsg('Quota journalier anti-spam atteint. Créez des brouillons ou attendez demain.');
      return;
    }

    setIsDispatching(true);
    cancelDispatchRef.current = false;
    setErrorMsg(null);
    setFeedback(null);

    let processed = 0;
    let currentDaily = dailySent;
    const maxAllowed = mode === 'send' ? Math.min(readyItems.length, remainingQuota) : readyItems.length;

    try {
      for (let i = 0; i < maxAllowed; i++) {
        if (cancelDispatchRef.current) break;

        const p = readyItems[i];
        const msg = drafts[p.id];
        const seq = sequences.find((s) => s.id === p.sequenceId);
        const step = seq?.steps.find((st) => st.stepNumber === p.currentStep);
        if (!seq || !step || !msg) continue;

        // Check Gmail reply before sending follow-up if stopOnReply is enabled
        if (mode === 'send' && seq.stopOnReply && p.gmailThreadId) {
          const check = await checkThreadForReply(token, p.gmailThreadId, userEmail);
          if (check.hasReply) {
            await updateProspectSequenceProgress(p.id, {
              status: 'repondu',
              nextActionAt: '',
            });
            continue;
          }
        }

        setDispatchStatus(
          mode === 'send'
            ? `Envoi Gmail (${i + 1}/${maxAllowed}) à ${p.companyName}...`
            : `Création brouillon (${i + 1}/${maxAllowed}) pour ${p.companyName}...`
        );

        if (mode === 'send') {
          const sent = await sendGmailMessage(token, {
            to: p.email,
            fromName: seq.senderName,
            fromEmail: userEmail,
            subject: msg.subject,
            body: msg.body,
            plainTextMode: seq.plainTextMode,
            threadId: p.gmailThreadId || undefined,
          });

          currentDaily++;
          await saveWorkspaceSetting(userId, settings, {
            dailySentCount: currentDaily,
            dailySentDate: today,
          });

          const nextStepObj = seq.steps.find((st) => st.stepNumber === step.stepNumber + 1);
          const nextDate = nextStepObj
            ? new Date(Date.now() + nextStepObj.delayDays * 86_400_000).toISOString()
            : '';

          await updateProspectSequenceProgress(p.id, {
            status: nextStepObj ? 'en_sequence' : 'envoye',
            currentStep: nextStepObj ? nextStepObj.stepNumber : step.stepNumber,
            nextActionAt: nextDate,
            lastContactedAt: new Date().toISOString(),
            gmailThreadId: sent.threadId,
            gmailMessageId: sent.id,
          });

          await createSendLogDoc(userId, {
            prospectId: p.id,
            prospectName: p.companyName,
            recipientEmail: p.email,
            channel: 'gmail',
            sequenceId: seq.id,
            stepNumber: step.stepNumber,
            subject: msg.subject,
            bodyPreview: msg.body.slice(0, 600),
            gmailMessageId: sent.id,
            gmailThreadId: sent.threadId,
            status: 'sent',
            spamScore: msg.spamScore,
            sentAt: new Date().toISOString(),
          });
        } else {
          const createdDraft = await createGmailDraft(token, {
            to: p.email,
            fromName: seq.senderName,
            fromEmail: userEmail,
            subject: msg.subject,
            body: msg.body,
            plainTextMode: seq.plainTextMode,
            threadId: p.gmailThreadId || undefined,
          });

          await createSendLogDoc(userId, {
            prospectId: p.id,
            prospectName: p.companyName,
            recipientEmail: p.email,
            channel: 'gmail_draft',
            sequenceId: seq.id,
            stepNumber: step.stepNumber,
            subject: msg.subject,
            bodyPreview: msg.body.slice(0, 600),
            gmailMessageId: createdDraft.messageId,
            gmailThreadId: createdDraft.threadId,
            status: 'draft',
            spamScore: msg.spamScore,
            sentAt: new Date().toISOString(),
          });
        }

        processed++;

        // Anti-spam randomized jitter delay between real sends
        if (mode === 'send' && i < maxAllowed - 1 && !cancelDispatchRef.current) {
          const minS = Math.max(5, seq.minDelaySec);
          const maxS = Math.max(minS, seq.maxDelaySec);
          const delaySec = Math.floor(minS + Math.random() * (maxS - minS));
          for (let rem = delaySec; rem > 0; rem--) {
            if (cancelDispatchRef.current) break;
            setDispatchStatus(`Pause anti-spam avant le prochain envoi : ${rem}s...`);
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
      }

      setFeedback(
        mode === 'send'
          ? `${processed} e-mail(s) envoyé(s) via Gmail en respectant la cadence anti-spam.`
          : `${processed} brouillon(s) créé(s) dans votre boîte Gmail.`
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur lors de l’envoi Gmail.');
    } finally {
      setIsDispatching(false);
      setDispatchStatus('');
    }
  };

  const handleCompleteMultiChannelTask = async (
    p: Prospect,
    channel: 'whatsapp' | 'linkedin' | 'phone'
  ) => {
    const seq = sequences.find((s) => s.id === p.sequenceId);
    const step = seq?.steps.find((st) => st.stepNumber === p.currentStep);
    if (!seq || !step) return;

    const nextStepObj = seq.steps.find((st) => st.stepNumber === step.stepNumber + 1);
    const nextDate = nextStepObj
      ? new Date(Date.now() + nextStepObj.delayDays * 86_400_000).toISOString()
      : '';

    await updateProspectSequenceProgress(p.id, {
      status: nextStepObj ? 'en_sequence' : 'envoye',
      currentStep: nextStepObj ? nextStepObj.stepNumber : step.stepNumber,
      nextActionAt: nextDate,
      lastContactedAt: new Date().toISOString(),
    });

    await createSendLogDoc(userId, {
      prospectId: p.id,
      prospectName: p.companyName,
      recipientEmail: p.email || p.phone,
      channel,
      sequenceId: seq.id,
      stepNumber: step.stepNumber,
      subject: `Action ${channel} effectuée`,
      bodyPreview: drafts[p.id]?.whatsappMessage || drafts[p.id]?.linkedinMessage || step.objective,
      gmailMessageId: '',
      gmailThreadId: p.gmailThreadId,
      status: 'task_done',
      spamScore: 100,
      sentAt: new Date().toISOString(),
    });
  };

  const readyEmailsCount = emailQueue.filter((p) => Boolean(drafts[p.id])).length;

  return (
    <div className="space-y-5">
      {/* Quota & Reply Checker Bar */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1.5 min-w-[220px] flex-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-800">
                Quota anti-spam Gmail du jour
              </span>
              <span className="font-mono font-semibold text-slate-900 tabular-nums">
                {dailySent} / {dailyLimit} envoyés
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className={`h-full transition-all ${
                  dailySent >= dailyLimit ? 'bg-red-600' : 'bg-blue-600'
                }`}
                style={{ width: `${Math.min(100, (dailySent / Math.max(1, dailyLimit)) * 100)}%` }}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCheckGmailReplies}
              disabled={isCheckingReplies || isDispatching}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {isCheckingReplies ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Vérifier réponses Gmail
            </button>

            <button
              type="button"
              onClick={handlePrepareMessages}
              disabled={isGeneratingBatch || enrolledDue.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {isGeneratingBatch ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              Générer messages IA ({enrolledDue.length})
            </button>
          </div>
        </div>

        <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white p-4 flex items-center justify-between gap-3">
          <div>
            <p className="text-xs text-slate-500">Envois prêts</p>
            <p className="text-lg font-bold text-slate-900 tabular-nums">
              {readyEmailsCount} / {emailQueue.length}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={readyEmailsCount === 0 || isDispatching}
              onClick={() =>
                needsWorkspaceAuth ? onRequestGoogleAuth() : setConfirmAction('draft')
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <FileEdit className="h-3.5 w-3.5" />
              Brouillons
            </button>
            {isDispatching ? (
              <button
                type="button"
                onClick={() => {
                  cancelDispatchRef.current = true;
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-700 whitespace-nowrap shrink-0"
              >
                <StopCircle className="h-3.5 w-3.5" />
                Stopper
              </button>
            ) : (
              <button
                type="button"
                disabled={readyEmailsCount === 0 || remainingQuota <= 0}
                onClick={() =>
                  needsWorkspaceAuth ? onRequestGoogleAuth() : setConfirmAction('send')
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Send className="h-3.5 w-3.5" />
                Envoyer Gmail
              </button>
            )}
          </div>
        </div>
      </div>

      {needsWorkspaceAuth && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              Reconnectez votre compte Google pour autoriser l’envoi réel et la lecture des réponses Gmail.
            </span>
          </div>
          <button
            type="button"
            onClick={onRequestGoogleAuth}
            className="rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-950 whitespace-nowrap shrink-0"
          >
            Autoriser Gmail &amp; Sheets
          </button>
        </div>
      )}

      {isDispatching && dispatchStatus && (
        <div className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-xs font-medium text-blue-900">
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
          <span>{dispatchStatus}</span>
        </div>
      )}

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

      {/* Email Queue Review Cards */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            File d’envoi e-mail Gmail ({emailQueue.length})
          </h3>
          <span className="text-xs text-slate-500">
            Relecture et ajustement avant expédition
          </span>
        </div>

        {emailQueue.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-slate-500">
            Aucun e-mail à envoyer pour le moment. Inscrivez des prospects enrichis (avec e-mail) dans une séquence depuis le CRM.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {emailQueue.map((p) => {
              const draft = drafts[p.id];
              return (
                <div key={p.id} className="p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900">{p.companyName}</span>
                      {p.openData?.directorName && (
                        <span className="rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[11px] font-medium text-indigo-800">
                          {p.openData.directorName}
                          {p.openData.directorRole ? ` · ${p.openData.directorRole}` : ''}
                        </span>
                      )}
                      <span className="font-mono text-xs text-slate-500">{p.email}</span>
                      {p.openData?.emailConfidence && p.openData.emailConfidence !== 'inconnu' && (
                        <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                          {p.openData.emailConfidence === 'verifie_site'
                            ? 'Vérifié site'
                            : p.openData.emailConfidence === 'deduit_mx'
                            ? 'MX actif'
                            : 'Générique'}
                        </span>
                      )}
                      {p.scoring && (
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] font-mono font-bold tabular-nums ${
                            p.scoring.score >= 70
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : p.scoring.score >= 45
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                              : 'bg-slate-100 text-slate-600 border border-slate-200'
                          }`}
                        >
                          {p.scoring.score}/100
                        </span>
                      )}
                      {p.scoring?.matchedProduct && (
                        <span className="text-xs font-medium text-blue-700">
                          · {p.scoring.matchedProduct}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 text-xs">
                      <span className="text-slate-500 tabular-nums">Étape {p.currentStep}</span>
                      {draft && (
                        <span
                          className={`font-mono font-semibold tabular-nums ${
                            draft.spamScore >= 85
                              ? 'text-emerald-700'
                              : draft.spamScore >= 65
                              ? 'text-amber-700'
                              : 'text-red-700'
                          }`}
                        >
                          Délivrabilité {draft.spamScore}/100
                        </span>
                      )}
                    </div>
                  </div>

                  {draft ? (
                    <div className="grid grid-cols-1 gap-2">
                      <input
                        type="text"
                        value={draft.subject}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [p.id]: { ...draft, subject: e.target.value },
                          }))
                        }
                        className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-900"
                      />
                      <textarea
                        rows={4}
                        value={draft.body}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [p.id]: { ...draft, body: e.target.value },
                          }))
                        }
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs leading-relaxed text-slate-700"
                      />
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">
                      Cliquez sur « Générer messages IA » ci-dessus pour préparer l’e-mail personnalisé.
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Multi-Channel Tasks (WhatsApp, LinkedIn, Phone) */}
      {multiChannelTasks.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 bg-slate-50 px-4 py-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Tâches Multi-canaux ({multiChannelTasks.length})
            </h3>
          </div>
          <div className="divide-y divide-slate-100">
            {multiChannelTasks.map((p) => {
              const seq = sequences.find((s) => s.id === p.sequenceId);
              const step = seq?.steps.find((st) => st.stepNumber === p.currentStep);
              const draft = drafts[p.id];
              const msgText =
                step?.channel === 'whatsapp'
                  ? draft?.whatsappMessage || interpolateTemplate(step.bodyTemplate, p)
                  : draft?.linkedinMessage || interpolateTemplate(step?.bodyTemplate || '', p);
              const waUrl = p.whatsapp
                ? `${p.whatsapp}?text=${encodeURIComponent(msgText)}`
                : '';

              return (
                <div key={p.id} className="p-4 flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1 flex-1 min-w-[240px]">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
                      {step?.channel === 'whatsapp' ? (
                        <MessageCircle className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <Linkedin className="h-4 w-4 text-blue-600" />
                      )}
                      <span>{p.companyName}</span>
                      {p.openData?.directorName && (
                        <span className="text-xs font-medium text-indigo-700">
                          · {p.openData.directorName}
                        </span>
                      )}
                      <span className="text-xs font-normal text-slate-500">
                        · Étape {p.currentStep}
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-slate-600">{msgText}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {safeHref(waUrl) && (
                      <a
                        href={safeHref(waUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100"
                      >
                        Ouvrir WhatsApp
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {safeHref(p.openData?.directorLinkedIn || p.linkedin || p.openData?.directorLinkedInSearchUrl) && (
                      <a
                        href={safeHref(p.openData?.directorLinkedIn || p.linkedin || p.openData?.directorLinkedInSearchUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100"
                      >
                        {p.openData?.directorLinkedIn
                          ? 'LinkedIn Dirigeant'
                          : p.linkedin
                          ? 'Profil LinkedIn'
                          : 'Rechercher Dirigeant'}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {p.phone && (
                      <a
                        href={`tel:${p.phone}`}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                      >
                        <Phone className="h-3 w-3" />
                        {p.phone}
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        handleCompleteMultiChannelTask(
                          p,
                          step?.channel === 'whatsapp' ? 'whatsapp' : 'linkedin'
                        )
                      }
                      className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                    >
                      Marquer effectué
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Send Logs Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Journal d’activité Gmail &amp; multi-canal ({sendLogs.length})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                <th className="px-4 py-2.5">Date</th>
                <th className="px-3 py-2.5">Prospect</th>
                <th className="px-3 py-2.5">Canal</th>
                <th className="px-3 py-2.5">Objet</th>
                <th className="px-3 py-2.5 text-right">Score</th>
                <th className="px-4 py-2.5 text-right">Statut</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {sendLogs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    Aucun envoi enregistré pour l’instant.
                  </td>
                </tr>
              ) : (
                sendLogs.slice(0, 40).map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                      {log.sentAt.slice(0, 16).replace('T', ' ')}
                    </td>
                    <td className="px-3 py-2.5 font-medium text-slate-900">
                      {log.prospectName}
                    </td>
                    <td className="px-3 py-2.5 text-slate-600">{log.channel}</td>
                    <td className="px-3 py-2.5 max-w-[260px] truncate text-slate-700">
                      {log.subject}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">
                      {log.spamScore}/100
                    </td>
                    <td className="px-4 py-2.5 text-right font-semibold">
                      <span
                        className={
                          log.status === 'replied'
                            ? 'text-emerald-700'
                            : log.status === 'sent'
                            ? 'text-blue-700'
                            : 'text-slate-600'
                        }
                      >
                        {log.status}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Explicit Confirmation Modals (workspace-integration mandatory requirement) */}
      <ConfirmModal
        open={confirmAction === 'send'}
        title="Confirmer l’envoi via Gmail"
        description={`Vous allez envoyer jusqu’à ${Math.min(
          readyEmailsCount,
          remainingQuota
        )} e-mail(s) depuis votre compte Gmail (${userEmail}) avec espacement anti-spam.`}
        details={emailQueue
          .filter((p) => drafts[p.id])
          .slice(0, Math.min(5, remainingQuota))
          .map((p) => `${p.companyName} (${p.email})`)}
        confirmLabel="Lancer l’envoi Gmail"
        onConfirm={() => executeBatchGmail('send')}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmModal
        open={confirmAction === 'draft'}
        title="Créer des brouillons dans Gmail"
        description={`Créer ${readyEmailsCount} brouillon(s) personnalisé(s) directement dans votre compte Gmail (${userEmail}) sans les envoyer immédiatement.`}
        details={emailQueue
          .filter((p) => drafts[p.id])
          .slice(0, 5)
          .map((p) => `${p.companyName} (${p.email})`)}
        confirmLabel="Créer les brouillons"
        onConfirm={() => executeBatchGmail('draft')}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
};
