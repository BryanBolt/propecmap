import {
  collection,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  limit,
  serverTimestamp,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  BusinessProfile,
  DataGouvCandidate,
  MapSearchCandidate,
  OpenDataProfile,
  Prospect,
  ProspectScoring,
  SendLog,
  Sequence,
  SiteAudit,
  WorkspaceSetting,
} from '../types';
import { computeProspectScore, DEFAULT_SITE_AUDIT } from './scoringEngine';

export function sanitizeDocId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `id_${Date.now()}`;
}

export function subscribeProspects(
  uid: string,
  onData: (items: Prospect[]) => void,
  onError?: (err: Error) => void
) {
  const q = query(collection(db, 'prospects'), where('ownerId', '==', uid), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      const items: Prospect[] = snap.docs.map((d) => ({
        ...(d.data() as Omit<Prospect, 'id'>),
        id: d.id,
      }));
      onData(items);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'prospects');
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    }
  );
}

export function sanitizeSiteAudit(audit?: Partial<SiteAudit>): SiteAudit {
  return {
    cms: (audit?.cms || '').slice(0, 80),
    cmsVersion: (audit?.cmsVersion || '').slice(0, 40),
    cmsOutdated: Boolean(audit?.cmsOutdated),
    seoScore: Math.max(0, Math.min(100, Math.round(Number(audit?.seoScore) || 0))),
    seoIssues: Array.isArray(audit?.seoIssues)
      ? audit.seoIssues.slice(0, 8).map((s) => String(s).slice(0, 160))
      : [],
    siteYear: Math.max(0, Math.min(2030, Math.round(Number(audit?.siteYear) || 0))),
    socialFollowers: Math.max(0, Math.min(100_000_000, Math.round(Number(audit?.socialFollowers) || 0))),
    socialActivity: audit?.socialActivity || 'inconnu',
    linkedinDetails: (audit?.linkedinDetails || '').slice(0, 300),
  };
}

export function sanitizeScoring(scoring?: Partial<ProspectScoring>): ProspectScoring {
  return {
    score: Math.max(0, Math.min(100, Math.round(Number(scoring?.score) || 0))),
    tier: scoring?.tier || 'non_score',
    matchedProduct: (scoring?.matchedProduct || '').slice(0, 160),
    reasons: Array.isArray(scoring?.reasons)
      ? scoring.reasons.slice(0, 8).map((r) => String(r).slice(0, 200))
      : [],
  };
}

export function sanitizeOpenData(od?: Partial<OpenDataProfile>): OpenDataProfile {
  return {
    siren: (od?.siren || '').slice(0, 20),
    siret: (od?.siret || '').slice(0, 25),
    legalForm: (od?.legalForm || '').slice(0, 100),
    nafCode: (od?.nafCode || '').slice(0, 20),
    nafLabel: (od?.nafLabel || '').slice(0, 200),
    creationDate: (od?.creationDate || '').slice(0, 24),
    employeeRange: (od?.employeeRange || '').slice(0, 80),
    revenue: Math.max(0, Math.round(Number(od?.revenue) || 0)),
    netIncome: Math.round(Number(od?.netIncome) || 0),
    revenueYear: (od?.revenueYear || '').slice(0, 10),
    labels: Array.isArray(od?.labels) ? od.labels.slice(0, 8).map((l) => String(l).slice(0, 40)) : [],
    directorName: (od?.directorName || '').slice(0, 160),
    directorFirstName: (od?.directorFirstName || '').slice(0, 80),
    directorLastName: (od?.directorLastName || '').slice(0, 80),
    directorRole: (od?.directorRole || '').slice(0, 120),
    directorLinkedIn: (od?.directorLinkedIn || '').slice(0, 300),
    directorLinkedInSearchUrl: (od?.directorLinkedInSearchUrl || '').slice(0, 400),
    directorEmail: (od?.directorEmail || '').slice(0, 200),
    emailConfidence: od?.emailConfidence || 'inconnu',
    emailCandidates: Array.isArray(od?.emailCandidates)
      ? od.emailCandidates.slice(0, 8).map((e) => String(e).slice(0, 200))
      : [],
    mxValid: Boolean(od?.mxValid),
    mxProvider: (od?.mxProvider || '').slice(0, 80),
    allDirectors: Array.isArray(od?.allDirectors)
      ? od.allDirectors.slice(0, 6).map((d) => ({
          fullName: String(d.fullName || '').slice(0, 160),
          firstName: String(d.firstName || '').slice(0, 80),
          lastName: String(d.lastName || '').slice(0, 80),
          role: String(d.role || '').slice(0, 120),
        }))
      : [],
    openGraph: {
      title: (od?.openGraph?.title || '').slice(0, 200),
      description: (od?.openGraph?.description || '').slice(0, 400),
      siteName: (od?.openGraph?.siteName || '').slice(0, 120),
      type: (od?.openGraph?.type || '').slice(0, 80),
      image: (od?.openGraph?.image || '').slice(0, 400),
      schemaFounders: Array.isArray(od?.openGraph?.schemaFounders)
        ? od.openGraph.schemaFounders.slice(0, 5).map((s) => String(s).slice(0, 100))
        : [],
    },
    matchedAt: (od?.matchedAt || '').slice(0, 64),
  };
}

export async function createProspectFromDataGouv(
  uid: string,
  candidate: DataGouvCandidate,
  businessProfile?: BusinessProfile
): Promise<string> {
  const prospectId = sanitizeDocId(`dg_${candidate.siren || Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  const ref = doc(db, 'prospects', prospectId);
  const linkedinKeywords = [candidate.directorName, candidate.companyName].filter(Boolean).join(' ');
  const initialOpenData: OpenDataProfile = sanitizeOpenData({
    siren: candidate.siren,
    siret: candidate.siret,
    legalForm: candidate.legalForm,
    nafCode: candidate.nafCode,
    nafLabel: candidate.nafLabel,
    creationDate: candidate.creationDate,
    employeeRange: candidate.employeeRange,
    revenue: candidate.revenue,
    netIncome: candidate.netIncome,
    revenueYear: candidate.revenueYear,
    labels: candidate.labels,
    directorName: candidate.directorName,
    directorFirstName: candidate.directorFirstName,
    directorLastName: candidate.directorLastName,
    directorRole: candidate.directorRole,
    directorLinkedInSearchUrl: linkedinKeywords
      ? `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(linkedinKeywords)}`
      : '',
    allDirectors: candidate.allDirectors,
    matchedAt: new Date().toISOString(),
  });

  const baseProspect: Prospect = {
    id: prospectId,
    ownerId: uid,
    placeId: '',
    companyName: candidate.companyName.slice(0, 200) || 'Entreprise',
    category: (candidate.nafLabel || candidate.nafCode || 'Entreprise française').slice(0, 120),
    address: candidate.address.slice(0, 300),
    city: candidate.city.slice(0, 120),
    lat: Number(candidate.lat) || 0,
    lng: Number(candidate.lng) || 0,
    phone: '',
    website: '',
    googleMapsUri: '',
    rating: 0,
    reviewCount: 0,
    email: '',
    extraEmails: [],
    whatsapp: '',
    linkedin: '',
    instagram: '',
    facebook: '',
    twitter: '',
    siteSummary: '',
    enriched: false,
    siteAudit: DEFAULT_SITE_AUDIT,
    openData: initialOpenData,
    status: 'nouveau',
    sequenceId: '',
    currentStep: 0,
    nextActionAt: '',
    lastContactedAt: '',
    gmailThreadId: '',
    gmailMessageId: '',
    notes: candidate.directorName
      ? `Dirigeant officiel : ${candidate.directorName} (${candidate.directorRole || 'Dirigeant'}) · SIREN ${candidate.siren}`
      : `SIREN ${candidate.siren}`,
    source: 'data_gouv',
  };
  const initialScoring = computeProspectScore(baseProspect, businessProfile);

  try {
    await setDoc(ref, {
      ownerId: baseProspect.ownerId,
      placeId: baseProspect.placeId,
      companyName: baseProspect.companyName,
      category: baseProspect.category,
      address: baseProspect.address,
      city: baseProspect.city,
      lat: baseProspect.lat,
      lng: baseProspect.lng,
      phone: baseProspect.phone,
      website: baseProspect.website,
      googleMapsUri: baseProspect.googleMapsUri,
      rating: baseProspect.rating,
      reviewCount: baseProspect.reviewCount,
      email: baseProspect.email,
      extraEmails: baseProspect.extraEmails,
      whatsapp: baseProspect.whatsapp,
      linkedin: baseProspect.linkedin,
      instagram: baseProspect.instagram,
      facebook: baseProspect.facebook,
      twitter: baseProspect.twitter,
      siteSummary: baseProspect.siteSummary,
      enriched: baseProspect.enriched,
      siteAudit: sanitizeSiteAudit(DEFAULT_SITE_AUDIT),
      scoring: sanitizeScoring(initialScoring),
      openData: initialOpenData,
      status: baseProspect.status,
      sequenceId: baseProspect.sequenceId,
      currentStep: baseProspect.currentStep,
      nextActionAt: baseProspect.nextActionAt,
      lastContactedAt: baseProspect.lastContactedAt,
      gmailThreadId: baseProspect.gmailThreadId,
      gmailMessageId: baseProspect.gmailMessageId,
      notes: baseProspect.notes,
      source: baseProspect.source,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return prospectId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `prospects/${prospectId}`);
  }
}

export async function createProspectFromCandidate(
  uid: string,
  candidate: MapSearchCandidate,
  businessProfile?: BusinessProfile
): Promise<string> {
  const prospectId = sanitizeDocId(candidate.placeId || `gm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const ref = doc(db, 'prospects', prospectId);
  const baseProspect: Prospect = {
    id: prospectId,
    ownerId: uid,
    placeId: candidate.placeId.slice(0, 160),
    companyName: candidate.companyName.slice(0, 200) || 'Entreprise',
    category: candidate.category.slice(0, 120),
    address: candidate.address.slice(0, 300),
    city: candidate.city.slice(0, 120),
    lat: Number(candidate.lat) || 0,
    lng: Number(candidate.lng) || 0,
    phone: candidate.phone.slice(0, 60),
    website: candidate.website.slice(0, 500),
    googleMapsUri: candidate.googleMapsUri.slice(0, 500),
    rating: Number(candidate.rating) || 0,
    reviewCount: Math.max(0, Math.round(Number(candidate.reviewCount) || 0)),
    email: '',
    extraEmails: [],
    whatsapp: '',
    linkedin: '',
    instagram: '',
    facebook: '',
    twitter: '',
    siteSummary: '',
    enriched: false,
    siteAudit: DEFAULT_SITE_AUDIT,
    status: 'nouveau',
    sequenceId: '',
    currentStep: 0,
    nextActionAt: '',
    lastContactedAt: '',
    gmailThreadId: '',
    gmailMessageId: '',
    notes: '',
    source: 'google_maps',
  };
  const initialScoring = computeProspectScore(baseProspect, businessProfile);

  try {
    await setDoc(ref, {
      ownerId: baseProspect.ownerId,
      placeId: baseProspect.placeId,
      companyName: baseProspect.companyName,
      category: baseProspect.category,
      address: baseProspect.address,
      city: baseProspect.city,
      lat: baseProspect.lat,
      lng: baseProspect.lng,
      phone: baseProspect.phone,
      website: baseProspect.website,
      googleMapsUri: baseProspect.googleMapsUri,
      rating: baseProspect.rating,
      reviewCount: baseProspect.reviewCount,
      email: baseProspect.email,
      extraEmails: baseProspect.extraEmails,
      whatsapp: baseProspect.whatsapp,
      linkedin: baseProspect.linkedin,
      instagram: baseProspect.instagram,
      facebook: baseProspect.facebook,
      twitter: baseProspect.twitter,
      siteSummary: baseProspect.siteSummary,
      enriched: baseProspect.enriched,
      siteAudit: sanitizeSiteAudit(DEFAULT_SITE_AUDIT),
      scoring: sanitizeScoring(initialScoring),
      status: baseProspect.status,
      sequenceId: baseProspect.sequenceId,
      currentStep: baseProspect.currentStep,
      nextActionAt: baseProspect.nextActionAt,
      lastContactedAt: baseProspect.lastContactedAt,
      gmailThreadId: baseProspect.gmailThreadId,
      gmailMessageId: baseProspect.gmailMessageId,
      notes: baseProspect.notes,
      source: baseProspect.source,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return prospectId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `prospects/${prospectId}`);
  }
}

export async function createManualOrSheetProspect(
  uid: string,
  input: {
    id?: string;
    companyName: string;
    category: string;
    city: string;
    address: string;
    phone: string;
    email: string;
    whatsapp: string;
    linkedin: string;
    instagram: string;
    facebook: string;
    website: string;
    rating: number;
    status: Prospect['status'];
    notes: string;
    source: Prospect['source'];
  },
  businessProfile?: BusinessProfile
): Promise<string> {
  const prospectId = sanitizeDocId(input.id || `pr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const ref = doc(db, 'prospects', prospectId);
  const baseProspect: Prospect = {
    id: prospectId,
    ownerId: uid,
    placeId: '',
    companyName: input.companyName.slice(0, 200) || 'Entreprise',
    category: input.category.slice(0, 120),
    address: input.address.slice(0, 300),
    city: input.city.slice(0, 120),
    lat: 0,
    lng: 0,
    phone: input.phone.slice(0, 60),
    website: input.website.slice(0, 500),
    googleMapsUri: '',
    rating: Math.min(5, Math.max(0, Number(input.rating) || 0)),
    reviewCount: 0,
    email: input.email.slice(0, 200),
    extraEmails: [],
    whatsapp: input.whatsapp.slice(0, 300),
    linkedin: input.linkedin.slice(0, 300),
    instagram: input.instagram.slice(0, 300),
    facebook: input.facebook.slice(0, 300),
    twitter: '',
    siteSummary: '',
    enriched: Boolean(input.email || input.whatsapp || input.linkedin),
    siteAudit: DEFAULT_SITE_AUDIT,
    status: input.status,
    sequenceId: '',
    currentStep: 0,
    nextActionAt: '',
    lastContactedAt: '',
    gmailThreadId: '',
    gmailMessageId: '',
    notes: input.notes.slice(0, 2000),
    source: input.source,
  };
  const initialScoring = computeProspectScore(baseProspect, businessProfile);

  try {
    await setDoc(ref, {
      ownerId: baseProspect.ownerId,
      placeId: baseProspect.placeId,
      companyName: baseProspect.companyName,
      category: baseProspect.category,
      address: baseProspect.address,
      city: baseProspect.city,
      lat: baseProspect.lat,
      lng: baseProspect.lng,
      phone: baseProspect.phone,
      website: baseProspect.website,
      googleMapsUri: baseProspect.googleMapsUri,
      rating: baseProspect.rating,
      reviewCount: baseProspect.reviewCount,
      email: baseProspect.email,
      extraEmails: baseProspect.extraEmails,
      whatsapp: baseProspect.whatsapp,
      linkedin: baseProspect.linkedin,
      instagram: baseProspect.instagram,
      facebook: baseProspect.facebook,
      twitter: baseProspect.twitter,
      siteSummary: baseProspect.siteSummary,
      enriched: baseProspect.enriched,
      siteAudit: sanitizeSiteAudit(DEFAULT_SITE_AUDIT),
      scoring: sanitizeScoring(initialScoring),
      status: baseProspect.status,
      sequenceId: baseProspect.sequenceId,
      currentStep: baseProspect.currentStep,
      nextActionAt: baseProspect.nextActionAt,
      lastContactedAt: baseProspect.lastContactedAt,
      gmailThreadId: baseProspect.gmailThreadId,
      gmailMessageId: baseProspect.gmailMessageId,
      notes: baseProspect.notes,
      source: baseProspect.source,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return prospectId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `prospects/${prospectId}`);
  }
}

export async function updateProspectEnrichmentOrProfile(
  prospectId: string,
  fields: Partial<
    Pick<
      Prospect,
      | 'companyName'
      | 'category'
      | 'address'
      | 'city'
      | 'phone'
      | 'website'
      | 'email'
      | 'extraEmails'
      | 'whatsapp'
      | 'linkedin'
      | 'instagram'
      | 'facebook'
      | 'twitter'
      | 'siteSummary'
      | 'enriched'
      | 'siteAudit'
      | 'scoring'
      | 'openData'
      | 'status'
      | 'notes'
    >
  >
) {
  const ref = doc(db, 'prospects', prospectId);
  try {
    const sanitized: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (fields.companyName !== undefined) sanitized.companyName = fields.companyName.slice(0, 200);
    if (fields.category !== undefined) sanitized.category = fields.category.slice(0, 120);
    if (fields.address !== undefined) sanitized.address = fields.address.slice(0, 300);
    if (fields.city !== undefined) sanitized.city = fields.city.slice(0, 120);
    if (fields.phone !== undefined) sanitized.phone = fields.phone.slice(0, 60);
    if (fields.website !== undefined) sanitized.website = fields.website.slice(0, 500);
    if (fields.email !== undefined) sanitized.email = fields.email.slice(0, 200);
    if (fields.extraEmails !== undefined) {
      sanitized.extraEmails = fields.extraEmails.slice(0, 10).map((e) => e.slice(0, 200));
    }
    if (fields.whatsapp !== undefined) sanitized.whatsapp = fields.whatsapp.slice(0, 300);
    if (fields.linkedin !== undefined) sanitized.linkedin = fields.linkedin.slice(0, 300);
    if (fields.instagram !== undefined) sanitized.instagram = fields.instagram.slice(0, 300);
    if (fields.facebook !== undefined) sanitized.facebook = fields.facebook.slice(0, 300);
    if (fields.twitter !== undefined) sanitized.twitter = fields.twitter.slice(0, 300);
    if (fields.siteSummary !== undefined) sanitized.siteSummary = fields.siteSummary.slice(0, 1200);
    if (fields.enriched !== undefined) sanitized.enriched = Boolean(fields.enriched);
    if (fields.siteAudit !== undefined) sanitized.siteAudit = sanitizeSiteAudit(fields.siteAudit);
    if (fields.scoring !== undefined) sanitized.scoring = sanitizeScoring(fields.scoring);
    if (fields.openData !== undefined) sanitized.openData = sanitizeOpenData(fields.openData);
    if (fields.status !== undefined) sanitized.status = fields.status;
    if (fields.notes !== undefined) sanitized.notes = fields.notes.slice(0, 2000);
    await updateDoc(ref, sanitized);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `prospects/${prospectId}`);
  }
}

export async function updateProspectSequenceProgress(
  prospectId: string,
  fields: Partial<
    Pick<
      Prospect,
      | 'status'
      | 'sequenceId'
      | 'currentStep'
      | 'nextActionAt'
      | 'lastContactedAt'
      | 'gmailThreadId'
      | 'gmailMessageId'
      | 'notes'
    >
  >
) {
  const ref = doc(db, 'prospects', prospectId);
  try {
    const sanitized: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (fields.status !== undefined) sanitized.status = fields.status;
    if (fields.sequenceId !== undefined) sanitized.sequenceId = fields.sequenceId.slice(0, 128);
    if (fields.currentStep !== undefined) sanitized.currentStep = Math.max(0, Math.min(20, fields.currentStep));
    if (fields.nextActionAt !== undefined) sanitized.nextActionAt = fields.nextActionAt.slice(0, 64);
    if (fields.lastContactedAt !== undefined) sanitized.lastContactedAt = fields.lastContactedAt.slice(0, 64);
    if (fields.gmailThreadId !== undefined) sanitized.gmailThreadId = fields.gmailThreadId.slice(0, 160);
    if (fields.gmailMessageId !== undefined) sanitized.gmailMessageId = fields.gmailMessageId.slice(0, 160);
    if (fields.notes !== undefined) sanitized.notes = fields.notes.slice(0, 2000);
    await updateDoc(ref, sanitized);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `prospects/${prospectId}`);
  }
}

export async function deleteProspectById(prospectId: string) {
  try {
    await deleteDoc(doc(db, 'prospects', prospectId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `prospects/${prospectId}`);
  }
}

export function subscribeSequences(
  uid: string,
  onData: (items: Sequence[]) => void,
  onError?: (err: Error) => void
) {
  const q = query(collection(db, 'sequences'), where('ownerId', '==', uid), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      const items: Sequence[] = snap.docs.map((d) => ({
        ...(d.data() as Omit<Sequence, 'id'>),
        id: d.id,
      }));
      onData(items);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'sequences');
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    }
  );
}

export async function createSequenceDoc(uid: string, seq: Omit<Sequence, 'id' | 'ownerId'>): Promise<string> {
  const seqId = sanitizeDocId(`seq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  try {
    await setDoc(doc(db, 'sequences', seqId), {
      ownerId: uid,
      name: seq.name.slice(0, 160) || 'Nouvelle séquence',
      offerContext: seq.offerContext.slice(0, 2000),
      senderName: seq.senderName.slice(0, 120),
      senderRole: seq.senderRole.slice(0, 120),
      tone: seq.tone,
      active: Boolean(seq.active),
      stopOnReply: Boolean(seq.stopOnReply),
      includeUnsubscribe: Boolean(seq.includeUnsubscribe),
      plainTextMode: Boolean(seq.plainTextMode),
      dailyQuota: Math.max(1, Math.min(500, Math.round(seq.dailyQuota))),
      hourlyCap: Math.max(1, Math.min(100, Math.round(seq.hourlyCap))),
      warmupEnabled: Boolean(seq.warmupEnabled),
      minDelaySec: Math.max(5, Math.min(600, Math.round(seq.minDelaySec))),
      maxDelaySec: Math.max(5, Math.min(900, Math.round(seq.maxDelaySec))),
      sendWindowStart: seq.sendWindowStart.slice(0, 10),
      sendWindowEnd: seq.sendWindowEnd.slice(0, 10),
      steps: seq.steps.slice(0, 10),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return seqId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `sequences/${seqId}`);
  }
}

export async function updateSequenceDoc(seqId: string, seq: Omit<Sequence, 'id' | 'ownerId'>) {
  try {
    await updateDoc(doc(db, 'sequences', seqId), {
      name: seq.name.slice(0, 160) || 'Séquence',
      offerContext: seq.offerContext.slice(0, 2000),
      senderName: seq.senderName.slice(0, 120),
      senderRole: seq.senderRole.slice(0, 120),
      tone: seq.tone,
      active: Boolean(seq.active),
      stopOnReply: Boolean(seq.stopOnReply),
      includeUnsubscribe: Boolean(seq.includeUnsubscribe),
      plainTextMode: Boolean(seq.plainTextMode),
      dailyQuota: Math.max(1, Math.min(500, Math.round(seq.dailyQuota))),
      hourlyCap: Math.max(1, Math.min(100, Math.round(seq.hourlyCap))),
      warmupEnabled: Boolean(seq.warmupEnabled),
      minDelaySec: Math.max(5, Math.min(600, Math.round(seq.minDelaySec))),
      maxDelaySec: Math.max(5, Math.min(900, Math.round(seq.maxDelaySec))),
      sendWindowStart: seq.sendWindowStart.slice(0, 10),
      sendWindowEnd: seq.sendWindowEnd.slice(0, 10),
      steps: seq.steps.slice(0, 10),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `sequences/${seqId}`);
  }
}

export async function deleteSequenceDoc(seqId: string) {
  try {
    await deleteDoc(doc(db, 'sequences', seqId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `sequences/${seqId}`);
  }
}

export function subscribeSendLogs(
  uid: string,
  onData: (items: SendLog[]) => void,
  onError?: (err: Error) => void
) {
  const q = query(collection(db, 'sendLogs'), where('ownerId', '==', uid), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      const items: SendLog[] = snap.docs.map((d) => ({
        ...(d.data() as Omit<SendLog, 'id'>),
        id: d.id,
      }));
      items.sort((a, b) => (b.sentAt || '').localeCompare(a.sentAt || ''));
      onData(items);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'sendLogs');
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    }
  );
}

export async function createSendLogDoc(uid: string, log: Omit<SendLog, 'id' | 'ownerId'>) {
  const logId = sanitizeDocId(`log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  try {
    await setDoc(doc(db, 'sendLogs', logId), {
      ownerId: uid,
      prospectId: sanitizeDocId(log.prospectId),
      prospectName: log.prospectName.slice(0, 200) || 'Prospect',
      recipientEmail: log.recipientEmail.slice(0, 200),
      channel: log.channel,
      sequenceId: log.sequenceId.slice(0, 128),
      stepNumber: Math.max(0, Math.min(20, Math.round(log.stepNumber))),
      subject: log.subject.slice(0, 300),
      bodyPreview: log.bodyPreview.slice(0, 2000),
      gmailMessageId: log.gmailMessageId.slice(0, 160),
      gmailThreadId: log.gmailThreadId.slice(0, 160),
      status: log.status,
      spamScore: Math.max(0, Math.min(100, Math.round(log.spamScore))),
      sentAt: log.sentAt.slice(0, 64),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `sendLogs/${logId}`);
  }
}

export function subscribeWorkspaceSetting(
  uid: string,
  onData: (setting: WorkspaceSetting | null) => void,
  onError?: (err: Error) => void
) {
  const ref = doc(db, 'workspaceSettings', uid);
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      onData(snap.data() as WorkspaceSetting);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.GET, `workspaceSettings/${uid}`);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    }
  );
}

export function sanitizeBusinessProfile(profile?: BusinessProfile): BusinessProfile | undefined {
  if (!profile) return undefined;
  return {
    businessName: (profile.businessName || '').slice(0, 160),
    businessOffer: (profile.businessOffer || '').slice(0, 1000),
    targetSectors: (profile.targetSectors || '').slice(0, 500),
    socialMode: profile.socialMode === 'active_bonus' ? 'active_bonus' : 'inactive_opportunity',
    products: (profile.products || []).slice(0, 10).map((prod) => ({
      id: sanitizeDocId(prod.id || `prod_${Date.now()}`),
      name: (prod.name || 'Offre').slice(0, 120),
      pitch: (prod.pitch || '').slice(0, 500),
      triggers: Array.isArray(prod.triggers) ? prod.triggers.slice(0, 10) : [],
      priorityBonus: Math.max(0, Math.min(25, Math.round(Number(prod.priorityBonus) || 0))),
    })),
    scoringWeights: {
      cmsOutdated: Math.max(0, Math.min(40, Math.round(Number(profile.scoringWeights?.cmsOutdated) || 0))),
      seoWeakness: Math.max(0, Math.min(40, Math.round(Number(profile.scoringWeights?.seoWeakness) || 0))),
      socialCross: Math.max(0, Math.min(40, Math.round(Number(profile.scoringWeights?.socialCross) || 0))),
      reputationOpp: Math.max(0, Math.min(40, Math.round(Number(profile.scoringWeights?.reputationOpp) || 0))),
      siteAge: Math.max(0, Math.min(40, Math.round(Number(profile.scoringWeights?.siteAge) || 0))),
    },
  };
}

export async function saveWorkspaceSetting(
  uid: string,
  current: WorkspaceSetting | null,
  patch: Partial<Omit<WorkspaceSetting, 'ownerId' | 'updatedAt'>>
) {
  const ref = doc(db, 'workspaceSettings', uid);
  const today = new Date().toISOString().slice(0, 10);
  const nextBusinessProfile = sanitizeBusinessProfile(patch.businessProfile ?? current?.businessProfile);

  const payload: Record<string, unknown> = {
    ownerId: uid,
    spreadsheetId: (patch.spreadsheetId ?? current?.spreadsheetId ?? '').slice(0, 200),
    spreadsheetTitle: (patch.spreadsheetTitle ?? current?.spreadsheetTitle ?? '').slice(0, 200),
    spreadsheetUrl: (patch.spreadsheetUrl ?? current?.spreadsheetUrl ?? '').slice(0, 500),
    sheetTabName: (patch.sheetTabName ?? current?.sheetTabName ?? 'Prospects').slice(0, 120),
    lastSyncAt: (patch.lastSyncAt ?? current?.lastSyncAt ?? '').slice(0, 64),
    lastSyncDirection: (patch.lastSyncDirection ?? current?.lastSyncDirection ?? '').slice(0, 32),
    dailySentCount: Math.max(
      0,
      Math.min(
        2000,
        Math.round(
          patch.dailySentCount ??
            (current?.dailySentDate === today ? current?.dailySentCount ?? 0 : 0)
        )
      )
    ),
    dailySentDate: (patch.dailySentDate ?? today).slice(0, 20),
    senderSignature: (patch.senderSignature ?? current?.senderSignature ?? '').slice(0, 1000),
    updatedAt: serverTimestamp(),
  };

  if (nextBusinessProfile) {
    payload.businessProfile = nextBusinessProfile;
  }

  try {
    if (!current) {
      await setDoc(ref, payload);
    } else {
      const updatePayload: Record<string, unknown> = {
        spreadsheetId: payload.spreadsheetId,
        spreadsheetTitle: payload.spreadsheetTitle,
        spreadsheetUrl: payload.spreadsheetUrl,
        sheetTabName: payload.sheetTabName,
        lastSyncAt: payload.lastSyncAt,
        lastSyncDirection: payload.lastSyncDirection,
        dailySentCount: payload.dailySentCount,
        dailySentDate: payload.dailySentDate,
        senderSignature: payload.senderSignature,
        updatedAt: serverTimestamp(),
      };
      if (nextBusinessProfile) {
        updatePayload.businessProfile = nextBusinessProfile;
      }
      await updateDoc(ref, updatePayload);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `workspaceSettings/${uid}`);
  }
}

export function buildDefaultSequence(senderName: string): Omit<Sequence, 'id' | 'ownerId'> {
  return {
    name: 'Prospection Locale B2B (Multi-canal)',
    offerContext:
      'Nous aidons les entreprises locales à transformer leurs visites Google Maps en clients qualifiés grâce à un audit rapide et des relances ciblées.',
    senderName: senderName || 'Votre nom',
    senderRole: 'Votre rôle',
    tone: 'professionnel',
    active: true,
    stopOnReply: true,
    includeUnsubscribe: true,
    plainTextMode: true,
    dailyQuota: 35,
    hourlyCap: 10,
    warmupEnabled: true,
    minDelaySec: 45,
    maxDelaySec: 120,
    sendWindowStart: '08:30',
    sendWindowEnd: '18:30',
    steps: [
      {
        id: 'step_1',
        stepNumber: 1,
        channel: 'gmail',
        delayDays: 0,
        condition: 'always',
        useAiPersonalization: true,
        objective: 'Premier contact personnalisé basé sur la fiche Google Maps et le site web.',
        subjectTemplate: 'Question rapide pour {{entreprise}} ({{ville}})',
        bodyTemplate:
          'Bonjour,\n\nJ’ai découvert {{entreprise}} à {{ville}} sur Google Maps et parcouru votre site. Nous accompagnons des acteurs en {{categorie}} pour capter plus de demandes locales.\n\nAuriez-vous 10 minutes cette semaine pour en échanger ?\n\nCordialement,',
      },
      {
        id: 'step_2',
        stepNumber: 2,
        channel: 'gmail',
        delayDays: 3,
        condition: 'if_no_reply',
        useAiPersonalization: true,
        objective: 'Relance douce à J+3 avec proposition de valeur concrète (audit offert).',
        subjectTemplate: 'Re: Question rapide pour {{entreprise}}',
        bodyTemplate:
          'Bonjour,\n\nJe me permets une courte relance suite à mon message précédent concernant {{entreprise}}. Je peux vous envoyer en 2 minutes une analyse vidéo ciblée sur votre visibilité locale.\n\nEst-ce pertinent pour vous ?',
      },
      {
        id: 'step_3',
        stepNumber: 3,
        channel: 'whatsapp',
        delayDays: 4,
        condition: 'if_no_reply',
        useAiPersonalization: true,
        objective: 'Relance multi-canal courte sur WhatsApp si aucune réponse par e-mail.',
        subjectTemplate: 'Message WhatsApp {{entreprise}}',
        bodyTemplate:
          'Bonjour ! Je vous ai envoyé un court e-mail au sujet de {{entreprise}} à {{ville}}. Seriez-vous disponible pour un rapide échange cette semaine ?',
      },
    ],
  };
}
