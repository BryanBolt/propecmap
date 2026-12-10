import React, { useEffect, useState } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { User } from 'firebase/auth';
import {
  MapPin,
  Users,
  Workflow,
  Send,
  FileSpreadsheet,
  LogOut,
  ShieldCheck,
  Target,
  Building2,
} from 'lucide-react';
import {
  initAuth,
  googleSignIn,
  logout,
  testConnection,
} from './lib/firebase';
import {
  subscribeProspects,
  subscribeSendLogs,
  subscribeSequences,
  subscribeWorkspaceSetting,
} from './lib/firestoreStore';
import { getActiveBusinessProfile } from './lib/scoringEngine';
import { Prospect, SendLog, Sequence, WorkspaceSetting, WorkspaceTab } from './types';
import { MapsProspectingView } from './components/MapsProspectingView';
import { DataGouvSearchView } from './components/DataGouvSearchView';
import { ProspectsCrmView } from './components/ProspectsCrmView';
import { BusinessScoringView } from './components/BusinessScoringView';
import { SequencesAutomationView } from './components/SequencesAutomationView';
import { OutreachQueueView } from './components/OutreachQueueView';
import { SheetsSyncView } from './components/SheetsSyncView';
import { ErrorBoundary } from './components/ErrorBoundary';

const MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';

const TAB_TITLES: Record<WorkspaceTab, { title: string; subtitle: string }> = {
  maps: {
    title: 'Prospection Google Maps',
    subtitle: 'Recherchez des entreprises locales et extrayez fiches, téléphones et sites web.',
  },
  opendata: {
    title: 'Annuaire Data.gouv & Dirigeants',
    subtitle: 'Ciblez les sociétés françaises (SIREN, NAF, effectif) et croisez Open Graph, LinkedIn et e-mails dirigeants.',
  },
  crm: {
    title: 'Base Prospects & Enrichissement',
    subtitle: 'Récoltez e-mails, WhatsApp, réseaux sociaux, CMS, SEO et score automatique.',
  },
  scoring: {
    title: 'Scoring Automatique & Offres',
    subtitle: 'Configurez votre business, vos produits et les pondérations (CMS, SEO, LinkedIn, avis, date).',
  },
  sequences: {
    title: 'Séquences IA & Anti-Spam',
    subtitle: 'Paramétrez vos relances automatisées, quotas journaliers Gmail et cadence d’envoi.',
  },
  outreach: {
    title: 'File d’envoi Gmail & Multi-canaux',
    subtitle: 'Générez les messages avec l’IA, détectez les réponses et exécutez vos campagnes.',
  },
  sheets: {
    title: 'Synchronisation Google Sheets',
    subtitle: 'Pilotez vos prospects bidirectionnellement entre l’interface et Google Sheets.',
  },
};

function GoogleLogoIcon() {
  return (
    <svg
      version="1.1"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      style={{ display: 'block', width: '18px', height: '18px' }}
    >
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
      <path fill="none" d="M0 0h48v48H0z" />
    </svg>
  );
}

export default function App() {
  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [hasWorkspaceToken, setHasWorkspaceToken] = useState(false);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('maps');
  const [prospects, setProspects] = useState<Prospect[]>([]);
  const [sequences, setSequences] = useState<Sequence[]>([]);
  const [sendLogs, setSendLogs] = useState<SendLog[]>([]);
  const [settings, setSettings] = useState<WorkspaceSetting | null>(null);

  // Listen for Demo Key quota exceeded events
  useEffect(() => {
    const onQuotaExceeded = () => setGmpQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  // Validate Firestore connectivity & initialize auth listener
  useEffect(() => {
    void testConnection();
    const unsub = initAuth(
      (authedUser, hasToken) => {
        setUser(authedUser);
        setHasWorkspaceToken(hasToken);
        setAuthReady(true);
      },
      () => {
        setUser(null);
        setHasWorkspaceToken(false);
        setAuthReady(true);
      }
    );
    return unsub;
  }, []);

  // Subscribe to user's Firestore collections once authenticated
  const uid = user?.uid;
  useEffect(() => {
    if (!authReady || !uid) {
      setProspects([]);
      setSequences([]);
      setSendLogs([]);
      setSettings(null);
      return;
    }

    const unsubProspects = subscribeProspects(uid, setProspects);
    const unsubSequences = subscribeSequences(uid, setSequences);
    const unsubLogs = subscribeSendLogs(uid, setSendLogs);
    const unsubSettings = subscribeWorkspaceSetting(uid, setSettings);

    return () => {
      unsubProspects();
      unsubSequences();
      unsubLogs();
      unsubSettings();
    };
  }, [authReady, uid]);

  const handleLogin = async () => {
    setIsLoggingIn(true);
    setLoginError(null);
    try {
      const result = await googleSignIn();
      if (result) {
        setUser(result.user);
        setHasWorkspaceToken(true);
      }
    } catch (err: unknown) {
      setLoginError(
        err instanceof Error ? err.message : 'La connexion Google a été interrompue.'
      );
    } finally {
      setIsLoggingIn(false);
    }
  };

  const today = new Date().toISOString().slice(0, 10);
  const dailySent = settings?.dailySentDate === today ? settings.dailySentCount : 0;
  const emailCount = prospects.filter((p) => Boolean(p.email)).length;
  const hotLeadsCount = prospects.filter((p) => (p.scoring?.score ?? 0) >= 70).length;
  const socialOrWaCount = prospects.filter(
    (p) => Boolean(p.whatsapp || p.linkedin || p.instagram || p.facebook)
  ).length;
  const repliedCount = prospects.filter((p) => p.status === 'repondu').length;
  const activeBusinessProfile = getActiveBusinessProfile(settings?.businessProfile);

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-slate-50 text-slate-900">
        {gmpQuotaExceeded && (
          <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
            <span>
              Google Maps Platform quota reached. If you are the app owner, visit{' '}
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-amber-950 hover:text-amber-800"
              >
                maps developer site
              </a>{' '}
              for instructions to update your account.
            </span>
          </div>
        )}

        {!authReady ? (
          <div className="flex min-h-screen items-center justify-center">
            <p className="text-sm text-slate-500">Initialisation de l’espace de travail...</p>
          </div>
        ) : !user ? (
          <div className="flex min-h-screen items-center justify-center px-6 py-12">
            <div className="w-full max-w-4xl grid grid-cols-1 gap-8 rounded-2xl border border-slate-200 bg-white p-8 lg:grid-cols-12 lg:p-10">
              <div className="lg:col-span-7 space-y-4">
                <p className="text-xs font-semibold text-blue-600">
                  ProspecMap · Prospection B2B Locale
                </p>
                <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl text-balance">
                  De Google Maps à Gmail &amp; Google Sheets, sans passer en spam
                </h1>
                <p className="text-sm leading-relaxed text-slate-600">
                  Extrayez des prospects locaux sur Google Maps, récoltez leurs e-mails, WhatsApp et réseaux sociaux depuis leurs sites web, générez vos relances personnalisées avec l’IA et pilotez le tout depuis l’interface ou Google Sheets.
                </p>

                <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2 text-xs text-slate-700">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <p className="font-semibold text-slate-900">Google Maps + Enrichissement</p>
                    <p className="mt-1 text-slate-600">
                      Téléphones, sites, e-mails, WhatsApp, LinkedIn et Instagram.
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <p className="font-semibold text-slate-900">Automation Gmail Anti-Spam</p>
                    <p className="mt-1 text-slate-600">
                      Quotas journaliers, espacement aléatoire, relances et arrêt sur réponse.
                    </p>
                  </div>
                </div>
              </div>

              <div className="lg:col-span-5 flex flex-col justify-center rounded-xl border border-slate-200 bg-slate-50 p-6 space-y-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Connexion Google Workspace
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Connectez votre compte Google pour sauvegarder vos campagnes et autoriser l’envoi Gmail et la synchronisation Google Sheets.
                  </p>
                </div>

                {loginError && (
                  <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                    {loginError}
                  </p>
                )}

                <button
                  type="button"
                  onClick={handleLogin}
                  disabled={isLoggingIn}
                  className="gsi-material-button w-full"
                >
                  <div className="gsi-material-button-state" />
                  <div className="gsi-material-button-content-wrapper">
                    <div className="gsi-material-button-icon">
                      <GoogleLogoIcon />
                    </div>
                    <span className="gsi-material-button-contents">
                      {isLoggingIn ? 'Connexion en cours...' : 'Sign in with Google'}
                    </span>
                  </div>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <APIProvider apiKey={MAPS_API_KEY} language="fr" region="FR">
            <div className="flex min-h-screen flex-col lg:flex-row">
              {/* Persistent Left Sidebar */}
              <aside className="w-full border-b border-slate-200 bg-white lg:w-64 lg:shrink-0 lg:border-b-0 lg:border-r flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
                    <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
                      ProspecMap
                    </span>
                  </div>

                  <nav className="p-3 space-y-1">
                    {(
                      [
                        { id: 'maps', label: 'Prospection Maps', icon: MapPin },
                        { id: 'opendata', label: 'Annuaire Data.gouv', icon: Building2 },
                        { id: 'crm', label: `Base Prospects (${prospects.length})`, icon: Users },
                        { id: 'scoring', label: 'Scoring & Offres', icon: Target },
                        { id: 'sequences', label: 'Séquences & IA', icon: Workflow },
                        { id: 'outreach', label: 'File d’envoi & Canaux', icon: Send },
                        { id: 'sheets', label: 'Google Sheets Sync', icon: FileSpreadsheet },
                      ] as const
                    ).map((item) => {
                      const Icon = item.icon;
                      const active = activeTab === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setActiveTab(item.id)}
                          className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                            active
                              ? 'bg-blue-50 text-blue-700'
                              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                          }`}
                        >
                          <Icon className="h-4 w-4 shrink-0" />
                          <span className="truncate">{item.label}</span>
                        </button>
                      );
                    })}
                  </nav>
                </div>

                {/* Account & Workspace Token Status */}
                <div className="border-t border-slate-200 p-4 space-y-3">
                  <div className="flex items-center gap-2 text-xs text-slate-700">
                    <ShieldCheck
                      className={`h-4 w-4 shrink-0 ${
                        hasWorkspaceToken ? 'text-emerald-600' : 'text-amber-600'
                      }`}
                    />
                    <span className="truncate font-medium">{user.email}</span>
                  </div>

                  {!hasWorkspaceToken && (
                    <button
                      type="button"
                      onClick={handleLogin}
                      disabled={isLoggingIn}
                      className="gsi-material-button w-full"
                    >
                      <div className="gsi-material-button-content-wrapper">
                        <div className="gsi-material-button-icon">
                          <GoogleLogoIcon />
                        </div>
                        <span className="gsi-material-button-contents">
                          Activer Gmail / Sheets
                        </span>
                      </div>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => logout()}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    Déconnexion
                  </button>
                </div>
              </aside>

              {/* Main Workspace Content */}
              <div className="flex-1 min-w-0 flex flex-col">
                {/* Top Header */}
                <header className="border-b border-slate-200 bg-white px-6 py-4 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h1 className="text-lg font-semibold text-slate-900">
                      {TAB_TITLES[activeTab].title}
                    </h1>
                    <p className="text-xs text-slate-500">
                      {TAB_TITLES[activeTab].subtitle}
                    </p>
                  </div>

                  <div className="flex items-center gap-5 text-xs text-slate-600">
                    <div>
                      <span className="text-slate-400">Leads chauds (&gt;=70)</span>
                      <p className="font-mono font-semibold text-emerald-700 tabular-nums">
                        {hotLeadsCount}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-400">E-mails extraits</span>
                      <p className="font-mono font-semibold text-slate-900 tabular-nums">
                        {emailCount}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-400">WhatsApp / Réseaux</span>
                      <p className="font-mono font-semibold text-slate-900 tabular-nums">
                        {socialOrWaCount}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-400">Réponses</span>
                      <p className="font-mono font-semibold text-emerald-700 tabular-nums">
                        {repliedCount}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-400">Gmail aujourd’hui</span>
                      <p className="font-mono font-semibold text-blue-700 tabular-nums">
                        {dailySent}
                      </p>
                    </div>
                  </div>
                </header>

                <main className="flex-1 p-6 max-w-[1400px] w-full mx-auto">
                  {activeTab === 'maps' && (
                    <MapsProspectingView
                      userId={user.uid}
                      existingProspects={prospects}
                      businessProfile={activeBusinessProfile}
                      onNavigateCrm={() => setActiveTab('crm')}
                    />
                  )}
                  {activeTab === 'opendata' && (
                    <DataGouvSearchView
                      userId={user.uid}
                      existingProspects={prospects}
                      businessProfile={activeBusinessProfile}
                      onNavigateCrm={() => setActiveTab('crm')}
                    />
                  )}
                  {activeTab === 'crm' && (
                    <ProspectsCrmView
                      userId={user.uid}
                      prospects={prospects}
                      sequences={sequences}
                      businessProfile={activeBusinessProfile}
                      onGoToSequences={() => setActiveTab('sequences')}
                      onGoToOutreach={() => setActiveTab('outreach')}
                      onGoToScoring={() => setActiveTab('scoring')}
                    />
                  )}
                  {activeTab === 'scoring' && (
                    <BusinessScoringView
                      userId={user.uid}
                      prospects={prospects}
                      settings={settings}
                      onGoToCrm={() => setActiveTab('crm')}
                    />
                  )}
                  {activeTab === 'sequences' && (
                    <SequencesAutomationView
                      userId={user.uid}
                      userName={user.displayName || user.email || ''}
                      sequences={sequences}
                      prospects={prospects}
                    />
                  )}
                  {activeTab === 'outreach' && (
                    <OutreachQueueView
                      userId={user.uid}
                      userEmail={user.email || ''}
                      needsWorkspaceAuth={!hasWorkspaceToken}
                      onRequestGoogleAuth={handleLogin}
                      prospects={prospects}
                      sequences={sequences}
                      sendLogs={sendLogs}
                      settings={settings}
                    />
                  )}
                  {activeTab === 'sheets' && (
                    <SheetsSyncView
                      userId={user.uid}
                      needsWorkspaceAuth={!hasWorkspaceToken}
                      onRequestGoogleAuth={handleLogin}
                      prospects={prospects}
                      sendLogs={sendLogs}
                      settings={settings}
                      businessProfile={activeBusinessProfile}
                    />
                  )}
                </main>
              </div>
            </div>
          </APIProvider>
        )}
      </div>
    </ErrorBoundary>
  );
}
