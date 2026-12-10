import { Prospect, ProspectStatus, SendLog } from '../types';

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function encodeRfc2047(text: string): string {
  const hasNonAscii = /[^\x00-\x7F]/.test(text);
  if (!hasNonAscii) return text;
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `=?UTF-8?B?${btoa(binary)}?=`;
}

export function buildRawEmail(params: {
  to: string;
  fromName?: string;
  fromEmail: string;
  subject: string;
  body: string;
  plainTextMode: boolean;
}): string {
  const safeFrom = params.fromName
    ? `${encodeRfc2047(params.fromName)} <${params.fromEmail}>`
    : params.fromEmail;

  const contentType = params.plainTextMode
    ? 'text/plain; charset="UTF-8"'
    : 'text/html; charset="UTF-8"';

  const formattedBody = params.plainTextMode
    ? params.body
    : `<div style="font-family: Arial, sans-serif; font-size: 14px; line-height: 1.6; color: #1e293b;">${params.body
        .split('\n')
        .map((line) => (line.trim() ? `<p style="margin: 0 0 10px 0;">${escapeHtml(line)}</p>` : '<br/>'))
        .join('')}</div>`;

  const lines = [
    `From: ${safeFrom}`,
    `To: ${params.to}`,
    `Subject: ${encodeRfc2047(params.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: ${contentType}`,
    'Content-Transfer-Encoding: 8bit',
    '',
    formattedBody,
  ];

  return toBase64Url(lines.join('\r\n'));
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function sendGmailMessage(
  accessToken: string,
  params: {
    to: string;
    fromName?: string;
    fromEmail: string;
    subject: string;
    body: string;
    plainTextMode: boolean;
    threadId?: string;
  }
): Promise<{ id: string; threadId: string }> {
  const raw = buildRawEmail(params);
  const payload: Record<string, string> = { raw };
  if (params.threadId) {
    payload.threadId = params.threadId;
  }

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gmail API (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { id: string; threadId: string };
  return { id: data.id, threadId: data.threadId };
}

export async function createGmailDraft(
  accessToken: string,
  params: {
    to: string;
    fromName?: string;
    fromEmail: string;
    subject: string;
    body: string;
    plainTextMode: boolean;
    threadId?: string;
  }
): Promise<{ draftId: string; messageId: string; threadId: string }> {
  const raw = buildRawEmail(params);
  const message: Record<string, string> = { raw };
  if (params.threadId) {
    message.threadId = params.threadId;
  }

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/drafts', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ message }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gmail Draft (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as {
    id: string;
    message?: { id?: string; threadId?: string };
  };
  return {
    draftId: data.id,
    messageId: data.message?.id || '',
    threadId: data.message?.threadId || '',
  };
}

export async function checkThreadForReply(
  accessToken: string,
  threadId: string,
  userEmail: string
): Promise<{ hasReply: boolean; lastSnippet: string }> {
  const res = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}?format=metadata&metadataHeaders=From`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (!res.ok) {
    if (res.status === 404) return { hasReply: false, lastSnippet: '' };
    throw new Error(`Gmail Thread (${res.status})`);
  }

  const data = (await res.json()) as {
    messages?: Array<{
      snippet?: string;
      labelIds?: string[];
      payload?: { headers?: Array<{ name?: string; value?: string }> };
    }>;
  };

  const messages = data.messages || [];
  const lowerUser = userEmail.toLowerCase();

  for (const msg of messages) {
    const fromHeader =
      msg.payload?.headers?.find((h) => h.name?.toLowerCase() === 'from')?.value?.toLowerCase() || '';
    const isSentByUser = msg.labelIds?.includes('SENT') || (lowerUser && fromHeader.includes(lowerUser));
    if (!isSentByUser && fromHeader) {
      return { hasReply: true, lastSnippet: msg.snippet || '' };
    }
  }

  return { hasReply: false, lastSnippet: '' };
}

export const SHEET_HEADERS = [
  'ID Prospect',
  'Entreprise',
  'Catégorie',
  'Ville',
  'Adresse',
  'Téléphone',
  'Email',
  'WhatsApp',
  'LinkedIn',
  'Instagram',
  'Facebook',
  'Site Web',
  'Note Maps',
  'Statut CRM',
  'Étape Séquence',
  'Dernier Contact',
  'Thread Gmail',
  'Notes',
  'Source',
  'Score Lead',
  'Offre Matchée',
  'CMS',
  'Score SEO',
  'Année Site',
  'Activité Réseaux',
  'Abonnés',
  'SIREN',
  'Forme Juridique',
  'Effectif',
  'Dirigeant',
  'Fonction Dirigeant',
  'Email Dirigeant',
  'Fiabilité Email',
  'LinkedIn Dirigeant',
  'Open Graph Titre',
];

export const LOG_HEADERS = [
  'Date',
  'Entreprise',
  'Destinataire',
  'Canal',
  'Étape',
  'Objet',
  'Score Anti-Spam',
  'Statut',
];

export async function createSyncedSpreadsheet(
  accessToken: string,
  title: string
): Promise<{ spreadsheetId: string; title: string; url: string; tabName: string }> {
  const res = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: { title, locale: 'fr_FR' },
      sheets: [
        { properties: { title: 'Prospects', gridProperties: { frozenRowCount: 1 } } },
        { properties: { title: 'Journal_Envois', gridProperties: { frozenRowCount: 1 } } },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Sheets Create (${res.status}): ${errText}`);
  }

  const created = (await res.json()) as {
    spreadsheetId: string;
    spreadsheetUrl: string;
    properties: { title: string };
  };

  // Write headers in batch
  await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${created.spreadsheetId}/values:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: [
          { range: 'Prospects!A1', values: [SHEET_HEADERS] },
          { range: 'Journal_Envois!A1', values: [LOG_HEADERS] },
        ],
      }),
    }
  );

  return {
    spreadsheetId: created.spreadsheetId,
    title: created.properties.title,
    url: created.spreadsheetUrl,
    tabName: 'Prospects',
  };
}

export async function listAppSpreadsheets(
  accessToken: string
): Promise<Array<{ id: string; name: string; modifiedTime: string; webViewLink: string }>> {
  const q = encodeURIComponent(
    "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false"
  );
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime,webViewLink)&orderBy=modifiedTime desc&pageSize=20`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (!res.ok) {
    throw new Error(`Drive List (${res.status})`);
  }
  const data = (await res.json()) as {
    files?: Array<{ id: string; name: string; modifiedTime: string; webViewLink: string }>;
  };
  return data.files || [];
}

export async function inspectSpreadsheet(
  accessToken: string,
  spreadsheetId: string
): Promise<{
  spreadsheetId: string;
  title: string;
  url: string;
  tabs: string[];
}> {
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets.properties.title`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Sheets Read (${res.status}): ${errText}`);
  }
  const data = (await res.json()) as {
    spreadsheetId: string;
    spreadsheetUrl: string;
    properties: { title: string };
    sheets?: Array<{ properties: { title: string } }>;
  };

  return {
    spreadsheetId: data.spreadsheetId,
    title: data.properties.title,
    url: data.spreadsheetUrl,
    tabs: (data.sheets || []).map((s) => s.properties.title),
  };
}

export async function pushProspectsToSheet(
  accessToken: string,
  spreadsheetId: string,
  tabName: string,
  prospects: Prospect[],
  logs: SendLog[]
): Promise<{ rowsWritten: number }> {
  const escapedTab = `'${tabName.replace(/'/g, "''")}'`;

  const prospectRows = [
    SHEET_HEADERS,
    ...prospects.map((p) => [
      p.id,
      p.companyName,
      p.category,
      p.city,
      p.address,
      p.phone,
      p.email,
      p.whatsapp,
      p.linkedin,
      p.instagram,
      p.facebook,
      p.website,
      p.rating ? String(p.rating) : '',
      p.status,
      String(p.currentStep),
      p.lastContactedAt,
      p.gmailThreadId,
      p.notes,
      p.source,
      p.scoring ? String(p.scoring.score) : '',
      p.scoring?.matchedProduct || '',
      p.siteAudit?.cms ? `${p.siteAudit.cms}${p.siteAudit.cmsVersion ? ` ${p.siteAudit.cmsVersion}` : ''}` : '',
      p.enriched && p.website ? String(p.siteAudit?.seoScore ?? 0) : '',
      p.siteAudit?.siteYear ? String(p.siteAudit.siteYear) : '',
      p.siteAudit?.socialActivity || '',
      p.siteAudit?.socialFollowers ? String(p.siteAudit.socialFollowers) : '',
      p.openData?.siren || '',
      p.openData?.legalForm || '',
      p.openData?.employeeRange || '',
      p.openData?.directorName || '',
      p.openData?.directorRole || '',
      p.openData?.directorEmail || '',
      p.openData?.emailConfidence || '',
      p.openData?.directorLinkedIn || '',
      p.openData?.openGraph?.title || '',
    ]),
  ];

  // Clear existing range first so deleted rows don't linger
  await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(escapedTab + '!A1:AI5000')}:clear`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  const meta = await inspectSpreadsheet(accessToken, spreadsheetId);
  const dataBatch: Array<{ range: string; values: string[][] }> = [
    { range: `${escapedTab}!A1`, values: prospectRows },
  ];

  if (meta.tabs.includes('Journal_Envois')) {
    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent("'Journal_Envois'!A1:H5000")}:clear`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    const logRows = [
      LOG_HEADERS,
      ...logs.map((l) => [
        l.sentAt,
        l.prospectName,
        l.recipientEmail,
        l.channel,
        String(l.stepNumber),
        l.subject,
        String(l.spamScore),
        l.status,
      ]),
    ];
    dataBatch.push({ range: `'Journal_Envois'!A1`, values: logRows });
  }

  const updateRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: dataBatch,
      }),
    }
  );

  if (!updateRes.ok) {
    const errText = await updateRes.text();
    throw new Error(`Sheets Push (${updateRes.status}): ${errText}`);
  }

  return { rowsWritten: prospects.length };
}

export interface SheetParsedRow {
  id: string;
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
  status: ProspectStatus;
  notes: string;
}

const VALID_STATUSES: ProspectStatus[] = [
  'nouveau',
  'enrichi',
  'en_sequence',
  'envoye',
  'repondu',
  'qualifie',
  'desinscrit',
];

export async function pullProspectsFromSheet(
  accessToken: string,
  spreadsheetId: string,
  tabName: string
): Promise<SheetParsedRow[]> {
  const escapedTab = `'${tabName.replace(/'/g, "''")}'`;
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(escapedTab + '!A1:AI2000')}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Sheets Pull (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { values?: string[][] };
  const rows = data.values || [];
  if (rows.length <= 1) return [];

  const parsed: SheetParsedRow[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const companyName = (r[1] || '').trim();
    if (!companyName) continue;

    const rawStatus = (r[13] || 'nouveau').trim().toLowerCase() as ProspectStatus;
    const status = VALID_STATUSES.includes(rawStatus) ? rawStatus : 'nouveau';
    const ratingVal = Number.parseFloat(r[12] || '0');

    parsed.push({
      id: (r[0] || '').trim(),
      companyName,
      category: (r[2] || '').trim(),
      city: (r[3] || '').trim(),
      address: (r[4] || '').trim(),
      phone: (r[5] || '').trim(),
      email: (r[6] || '').trim().toLowerCase(),
      whatsapp: (r[7] || '').trim(),
      linkedin: (r[8] || '').trim(),
      instagram: (r[9] || '').trim(),
      facebook: (r[10] || '').trim(),
      website: (r[11] || '').trim(),
      rating: Number.isFinite(ratingVal) && ratingVal >= 0 && ratingVal <= 5 ? ratingVal : 0,
      status,
      notes: (r[17] || '').trim(),
    });
  }

  return parsed;
}

export function extractSpreadsheetIdFromInput(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match) return match[1];
  return trimmed;
}

export function computeLocalSpamScore(subject: string, body: string, includeUnsubscribe: boolean) {
  const warnings: string[] = [];
  let score = 100;
  const combined = `${subject} ${body}`.toLowerCase();
  const triggers = ['gratuit', '100%', 'urgent', 'offre exceptionnelle', 'cliquez ici', 'free'];
  const hits = triggers.filter((t) => combined.includes(t));
  if (hits.length) {
    score -= hits.length * 12;
    warnings.push(`Mots sensibles : ${hits.join(', ')}`);
  }
  if (((subject + body).match(/!/g) || []).length > 1) {
    score -= 10;
    warnings.push('Plus d’un point d’exclamation détecté.');
  }
  if (subject.length > 65) {
    score -= 8;
    warnings.push('Objet > 65 caractères.');
  }
  if ((body.match(/https?:\/\//gi) || []).length > 1) {
    score -= 12;
    warnings.push('Évitez plus d’un lien dans un e-mail de prospection.');
  }
  if (!includeUnsubscribe && !combined.includes('relance') && !combined.includes('désinscrire')) {
    score -= 6;
    warnings.push('Ajoutez une phrase de sortie courtoise.');
  }
  return { score: Math.max(0, Math.min(100, score)), warnings };
}
