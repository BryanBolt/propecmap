export type ProspectStatus =
  | 'nouveau'
  | 'enrichi'
  | 'en_sequence'
  | 'envoye'
  | 'repondu'
  | 'qualifie'
  | 'desinscrit';

export type ProspectSource = 'google_maps' | 'google_sheets' | 'manuel' | 'data_gouv';

export type SocialActivityLevel = 'inconnu' | 'inactif' | 'faible' | 'actif';
export type ScoreTier = 'non_score' | 'chaud' | 'tiede' | 'froid';
export type EmailConfidence = 'verifie_site' | 'deduit_mx' | 'generique' | 'inconnu';

export interface DirectorPerson {
  fullName: string;
  firstName: string;
  lastName: string;
  role: string;
}

export interface OpenGraphMeta {
  title: string;
  description: string;
  siteName: string;
  type: string;
  image: string;
  schemaFounders: string[];
}

export interface OpenDataProfile {
  siren: string;
  siret: string;
  legalForm: string;
  nafCode: string;
  nafLabel: string;
  creationDate: string;
  employeeRange: string;
  revenue: number;
  netIncome: number;
  revenueYear: string;
  labels: string[];
  directorName: string;
  directorFirstName: string;
  directorLastName: string;
  directorRole: string;
  directorLinkedIn: string;
  directorLinkedInSearchUrl: string;
  directorEmail: string;
  emailConfidence: EmailConfidence;
  emailCandidates: string[];
  mxValid: boolean;
  mxProvider: string;
  allDirectors: DirectorPerson[];
  openGraph?: OpenGraphMeta;
  matchedAt: string;
}

export interface DataGouvCandidate {
  siren: string;
  siret: string;
  companyName: string;
  legalForm: string;
  nafCode: string;
  nafLabel: string;
  creationDate: string;
  employeeRange: string;
  revenue: number;
  netIncome: number;
  revenueYear: string;
  address: string;
  postalCode: string;
  city: string;
  lat: number;
  lng: number;
  labels: string[];
  directorName: string;
  directorFirstName: string;
  directorLastName: string;
  directorRole: string;
  allDirectors: DirectorPerson[];
}

export interface SiteAudit {
  cms: string;
  cmsVersion: string;
  cmsOutdated: boolean;
  seoScore: number;
  seoIssues: string[];
  siteYear: number;
  socialFollowers: number;
  socialActivity: SocialActivityLevel;
  linkedinDetails: string;
}

export interface ProspectScoring {
  score: number;
  tier: ScoreTier;
  matchedProduct: string;
  reasons: string[];
}

export type ProductTrigger =
  | 'old_cms'
  | 'no_website'
  | 'low_seo'
  | 'bad_reviews'
  | 'low_reviews'
  | 'old_site'
  | 'inactive_social'
  | 'active_social'
  | 'wordpress'
  | 'prestashop'
  | 'shopify'
  | 'wix';

export interface BusinessProduct {
  id: string;
  name: string;
  pitch: string;
  triggers: ProductTrigger[];
  priorityBonus: number;
}

export interface ScoringWeights {
  cmsOutdated: number;
  seoWeakness: number;
  socialCross: number;
  reputationOpp: number;
  siteAge: number;
}

export interface BusinessProfile {
  businessName: string;
  businessOffer: string;
  targetSectors: string;
  socialMode: 'active_bonus' | 'inactive_opportunity';
  products: BusinessProduct[];
  scoringWeights: ScoringWeights;
}

export interface Prospect {
  id: string;
  ownerId: string;
  placeId: string;
  companyName: string;
  category: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  phone: string;
  website: string;
  googleMapsUri: string;
  rating: number;
  reviewCount: number;
  email: string;
  extraEmails: string[];
  whatsapp: string;
  linkedin: string;
  instagram: string;
  facebook: string;
  twitter: string;
  siteSummary: string;
  enriched: boolean;
  siteAudit?: SiteAudit;
  scoring?: ProspectScoring;
  openData?: OpenDataProfile;
  status: ProspectStatus;
  sequenceId: string;
  currentStep: number;
  nextActionAt: string;
  lastContactedAt: string;
  gmailThreadId: string;
  gmailMessageId: string;
  notes: string;
  source: ProspectSource;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type SequenceChannel = 'gmail' | 'whatsapp' | 'linkedin';

export interface SequenceStep {
  id: string;
  stepNumber: number;
  channel: SequenceChannel;
  delayDays: number;
  condition: 'always' | 'if_no_reply';
  useAiPersonalization: boolean;
  objective: string;
  subjectTemplate: string;
  bodyTemplate: string;
}

export type OutreachTone = 'professionnel' | 'chaleureux' | 'direct' | 'consultatif';

export interface Sequence {
  id: string;
  ownerId: string;
  name: string;
  offerContext: string;
  senderName: string;
  senderRole: string;
  tone: OutreachTone;
  active: boolean;
  stopOnReply: boolean;
  includeUnsubscribe: boolean;
  plainTextMode: boolean;
  dailyQuota: number;
  hourlyCap: number;
  warmupEnabled: boolean;
  minDelaySec: number;
  maxDelaySec: number;
  sendWindowStart: string;
  sendWindowEnd: string;
  steps: SequenceStep[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SendLog {
  id: string;
  ownerId: string;
  prospectId: string;
  prospectName: string;
  recipientEmail: string;
  channel: 'gmail' | 'gmail_draft' | 'whatsapp' | 'linkedin' | 'phone';
  sequenceId: string;
  stepNumber: number;
  subject: string;
  bodyPreview: string;
  gmailMessageId: string;
  gmailThreadId: string;
  status: 'sent' | 'draft' | 'replied' | 'task_done' | 'failed';
  spamScore: number;
  sentAt: string;
  createdAt?: unknown;
}

export interface WorkspaceSetting {
  ownerId: string;
  spreadsheetId: string;
  spreadsheetTitle: string;
  spreadsheetUrl: string;
  sheetTabName: string;
  lastSyncAt: string;
  lastSyncDirection: string;
  dailySentCount: number;
  dailySentDate: string;
  senderSignature: string;
  businessProfile?: BusinessProfile;
  updatedAt?: unknown;
}

export interface MapSearchCandidate {
  placeId: string;
  companyName: string;
  category: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  phone: string;
  website: string;
  googleMapsUri: string;
  rating: number;
  reviewCount: number;
  businessStatus: string;
}

export interface GeneratedOutreach {
  subject: string;
  body: string;
  whatsappMessage: string;
  linkedinMessage: string;
  personalizationAngle: string;
  spamScore: number;
  spamWarnings: string[];
}

export type WorkspaceTab = 'maps' | 'opendata' | 'crm' | 'scoring' | 'sequences' | 'outreach' | 'sheets';
