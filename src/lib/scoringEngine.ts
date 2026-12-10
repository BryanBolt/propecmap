import {
  BusinessProduct,
  BusinessProfile,
  ProductTrigger,
  Prospect,
  ProspectScoring,
  ScoreTier,
  SiteAudit,
} from '../types';

export const DEFAULT_SITE_AUDIT: SiteAudit = {
  cms: '',
  cmsVersion: '',
  cmsOutdated: false,
  seoScore: 0,
  seoIssues: [],
  siteYear: 0,
  socialFollowers: 0,
  socialActivity: 'inconnu',
  linkedinDetails: '',
};

export const TRIGGER_LABELS: Record<ProductTrigger, string> = {
  old_cms: 'CMS ou version obsolète',
  no_website: 'Aucun site web',
  low_seo: 'Score SEO faible (< 65/100)',
  bad_reviews: 'Note Google Maps faible (< 4.0)',
  low_reviews: 'Peu d’avis Google (< 15)',
  old_site: 'Site daté (>= 3 ans)',
  inactive_social: 'Réseaux sociaux inactifs',
  active_social: 'Réseaux actifs / abonnés',
  wordpress: 'Site WordPress',
  prestashop: 'Site PrestaShop',
  shopify: 'Site Shopify',
  wix: 'Site Wix',
};

export const DEFAULT_PRODUCTS: BusinessProduct[] = [
  {
    id: 'prod_web_refonte',
    name: 'Refonte Site Web & Migration CMS',
    pitch:
      'Modernisation des sites vieillissants (CMS ancien, vitesse, design mobile) pour transformer les visiteurs locaux en prospects.',
    triggers: ['old_cms', 'old_site', 'no_website', 'wix'],
    priorityBonus: 12,
  },
  {
    id: 'prod_seo_local',
    name: 'Audit & Optimisation SEO Local',
    pitch:
      'Correction technique SEO, balises Schema.org, maillage local et visibilité Google pour capter des demandes qualifiées.',
    triggers: ['low_seo', 'wordpress', 'prestashop'],
    priorityBonus: 10,
  },
  {
    id: 'prod_reputation',
    name: 'Boost Avis Google & E-Réputation',
    pitch:
      'Collecte automatisée d’avis clients positifs et gestion des avis négatifs sur Google Maps.',
    triggers: ['bad_reviews', 'low_reviews'],
    priorityBonus: 12,
  },
  {
    id: 'prod_social',
    name: 'Social Media & Acquisition LinkedIn',
    pitch:
      'Développement de l’audience LinkedIn/Instagram et génération de leads via les réseaux sociaux.',
    triggers: ['inactive_social', 'active_social'],
    priorityBonus: 8,
  },
];

export const DEFAULT_BUSINESS_PROFILE: BusinessProfile = {
  businessName: 'Votre entreprise',
  businessOffer:
    'Accompagnement digital des entreprises locales : refonte web, SEO local, e-réputation Google Maps et prospection multi-canaux.',
  targetSectors: '',
  socialMode: 'inactive_opportunity',
  products: DEFAULT_PRODUCTS,
  scoringWeights: {
    cmsOutdated: 20,
    seoWeakness: 25,
    socialCross: 15,
    reputationOpp: 20,
    siteAge: 20,
  },
};

export function getActiveBusinessProfile(profile?: BusinessProfile): BusinessProfile {
  if (!profile) return DEFAULT_BUSINESS_PROFILE;
  return {
    businessName: profile.businessName || DEFAULT_BUSINESS_PROFILE.businessName,
    businessOffer: profile.businessOffer || DEFAULT_BUSINESS_PROFILE.businessOffer,
    targetSectors: profile.targetSectors || '',
    socialMode: profile.socialMode || 'inactive_opportunity',
    products:
      Array.isArray(profile.products) && profile.products.length > 0
        ? profile.products
        : DEFAULT_PRODUCTS,
    scoringWeights: profile.scoringWeights || DEFAULT_BUSINESS_PROFILE.scoringWeights,
  };
}

export function detectProspectTriggers(prospect: Prospect): Set<ProductTrigger> {
  const triggers = new Set<ProductTrigger>();
  const audit = prospect.siteAudit;
  const currentYear = new Date().getFullYear();

  if (!prospect.website || audit?.cms === 'Aucun site web') {
    triggers.add('no_website');
  }
  if (audit?.cmsOutdated) {
    triggers.add('old_cms');
  }

  const cmsLower = (audit?.cms || '').toLowerCase();
  if (cmsLower.includes('wordpress')) triggers.add('wordpress');
  if (cmsLower.includes('prestashop')) triggers.add('prestashop');
  if (cmsLower.includes('shopify')) triggers.add('shopify');
  if (cmsLower.includes('wix')) triggers.add('wix');

  if (audit && prospect.website && audit.seoScore < 65) {
    triggers.add('low_seo');
  }

  if (audit?.siteYear && currentYear - audit.siteYear >= 3) {
    triggers.add('old_site');
  }

  if (prospect.rating > 0 && prospect.rating < 4.0) {
    triggers.add('bad_reviews');
  }
  if (prospect.reviewCount < 15) {
    triggers.add('low_reviews');
  }

  const hasSocial = Boolean(
    prospect.linkedin || prospect.instagram || prospect.facebook || prospect.twitter
  );
  if (audit?.socialActivity === 'actif' || (audit?.socialFollowers || 0) >= 200) {
    triggers.add('active_social');
  } else if (!hasSocial || audit?.socialActivity === 'inactif') {
    triggers.add('inactive_social');
  }

  return triggers;
}

export function computeProspectScore(
  prospect: Prospect,
  rawProfile?: BusinessProfile
): ProspectScoring {
  const profile = getActiveBusinessProfile(rawProfile);
  const w = profile.scoringWeights;
  const audit = prospect.siteAudit;
  const currentYear = new Date().getFullYear();

  const totalMaxWeight = Math.max(
    1,
    w.cmsOutdated + w.seoWeakness + w.socialCross + w.reputationOpp + w.siteAge
  );

  let rawPoints = 0;
  const reasons: string[] = [];

  // 1. CMS utilisé & version ancienne
  const cmsLower = (audit?.cms || '').toLowerCase();
  const anyProductTargetsThisCms = profile.products.some(
    (prod) =>
      (cmsLower.includes('wordpress') && prod.triggers.includes('wordpress')) ||
      (cmsLower.includes('prestashop') && prod.triggers.includes('prestashop')) ||
      (cmsLower.includes('shopify') && prod.triggers.includes('shopify')) ||
      (cmsLower.includes('wix') && prod.triggers.includes('wix'))
  );

  if (!prospect.website || audit?.cms === 'Aucun site web') {
    rawPoints += w.cmsOutdated;
    reasons.push('Aucun site web détecté : fort potentiel de création');
  } else if (audit?.cmsOutdated) {
    rawPoints += w.cmsOutdated;
    reasons.push(
      `CMS obsolète (${audit.cms}${audit.cmsVersion ? ` v${audit.cmsVersion}` : ''})`
    );
  } else if (cmsLower.includes('wix') || cmsLower.includes('éditeur ancien')) {
    rawPoints += w.cmsOutdated * 0.8;
    reasons.push(`${audit?.cms} détecté : fort potentiel de refonte`);
  } else if (anyProductTargetsThisCms && audit?.cms) {
    rawPoints += w.cmsOutdated * 0.65;
    reasons.push(`CMS ciblé par vos offres (${audit.cms})`);
  } else if (audit?.cms) {
    rawPoints += w.cmsOutdated * 0.2;
  }

  // 2. Score SEO du site
  if (!prospect.website) {
    rawPoints += w.seoWeakness * 0.85;
  } else if (audit && prospect.enriched) {
    if (audit.seoScore < 45) {
      rawPoints += w.seoWeakness;
      reasons.push(
        `Score SEO critique (${audit.seoScore}/100)${audit.seoIssues[0] ? ` : ${audit.seoIssues[0]}` : ''}`
      );
    } else if (audit.seoScore < 70) {
      rawPoints += w.seoWeakness * 0.65;
      reasons.push(`Score SEO perfectible (${audit.seoScore}/100)`);
    } else {
      rawPoints += w.seoWeakness * 0.15;
    }
  }

  // 3. Date du site / ancienneté
  if (audit?.siteYear && audit.siteYear > 0) {
    const age = currentYear - audit.siteYear;
    if (age >= 4) {
      rawPoints += w.siteAge;
      reasons.push(`Site daté (${audit.siteYear}, ${age} ans sans mise à jour visible)`);
    } else if (age >= 2) {
      rawPoints += w.siteAge * 0.55;
      reasons.push(`Dernière date détectée sur le site : ${audit.siteYear}`);
    } else {
      rawPoints += w.siteAge * 0.1;
    }
  } else if (audit?.cmsOutdated) {
    rawPoints += w.siteAge * 0.7;
  }

  // 4. Avis Google Maps (peu d'avis ou avis négatifs)
  if (prospect.rating > 0 && prospect.rating < 4.0) {
    rawPoints += w.reputationOpp;
    reasons.push(
      `Note Google Maps faible (${prospect.rating.toFixed(1)}/5 sur ${prospect.reviewCount} avis)`
    );
  } else if (prospect.reviewCount < 15) {
    rawPoints += w.reputationOpp * 0.85;
    reasons.push(`Peu d’avis Google Maps (${prospect.reviewCount} avis)`);
  } else if (prospect.rating < 4.3 || prospect.reviewCount < 35) {
    rawPoints += w.reputationOpp * 0.45;
  } else {
    rawPoints += w.reputationOpp * 0.1;
  }

  // 5. Croisement LinkedIn & Réseaux sociaux / abonnements
  const socialCount = [
    prospect.linkedin,
    prospect.instagram,
    prospect.facebook,
    prospect.twitter,
  ].filter(Boolean).length;
  const followers = audit?.socialFollowers || 0;
  const activity = audit?.socialActivity || (socialCount === 0 ? 'inactif' : 'faible');

  if (profile.socialMode === 'active_bonus') {
    if (activity === 'actif' || followers >= 250) {
      rawPoints += w.socialCross;
      reasons.push(
        `Réseaux sociaux actifs${followers > 0 ? ` (${followers.toLocaleString('fr-FR')} abonnés)` : ''}`
      );
    } else if (prospect.linkedin || socialCount >= 1) {
      rawPoints += w.socialCross * 0.55;
      if (audit?.linkedinDetails) {
        reasons.push(`Croisement LinkedIn : ${audit.linkedinDetails}`);
      }
    }
  } else {
    if (activity === 'inactif' || socialCount === 0) {
      rawPoints += w.socialCross;
      reasons.push('Réseaux sociaux absents ou inactifs sur le site');
    } else if (activity === 'faible' && followers < 150) {
      rawPoints += w.socialCross * 0.65;
      reasons.push(
        `Présence sociale limitée (${socialCount} canal${socialCount > 1 ? 'aux' : ''}${
          followers > 0 ? `, ${followers} abonnés` : ''
        })`
      );
    } else {
      rawPoints += w.socialCross * 0.25;
      if (followers > 0) {
        reasons.push(
          `Réseaux actifs croisés (${followers.toLocaleString('fr-FR')} abonnés)`
        );
      }
    }
  }

  // Normalize base weighted score to 0..85
  let finalScore = (rawPoints / totalMaxWeight) * 85;

  // 6. Product & Business Sector Alignment (+ up to 15 pts)
  const detectedTriggers = detectProspectTriggers(prospect);
  let bestProductName = profile.products[0]?.name || 'Offre principale';
  let bestMatchScore = -1;
  let bestMatchesCount = 0;

  for (const prod of profile.products) {
    const matches = prod.triggers.filter((t) => detectedTriggers.has(t)).length;
    const scoreForProd = matches * 12 + (matches > 0 ? prod.priorityBonus : 0);
    if (scoreForProd > bestMatchScore) {
      bestMatchScore = scoreForProd;
      bestProductName = prod.name;
      bestMatchesCount = matches;
    }
  }

  if (bestMatchesCount > 0) {
    finalScore += Math.min(12, bestMatchesCount * 4 + 3);
    reasons.unshift(`Offre idéale : ${bestProductName}`);
  }

  // Target sector bonus
  const targetKeywords = profile.targetSectors
    .split(/[,;\n]/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 2);
  if (targetKeywords.length > 0) {
    const cat = `${prospect.category} ${prospect.companyName} ${prospect.openData?.nafLabel || ''}`.toLowerCase();
    if (targetKeywords.some((kw) => cat.includes(kw))) {
      finalScore += 6;
      reasons.push(`Secteur prioritaire (${prospect.category || 'ciblé'})`);
    }
  }

  // Data.gouv decision maker identified
  if (prospect.openData?.directorName) {
    reasons.push(
      `Dirigeant identifié : ${prospect.openData.directorName}${
        prospect.openData.directorRole ? ` (${prospect.openData.directorRole})` : ''
      }`
    );
  }

  const clamped = Math.max(0, Math.min(100, Math.round(finalScore)));
  const tier: ScoreTier = clamped >= 70 ? 'chaud' : clamped >= 45 ? 'tiede' : 'froid';

  return {
    score: clamped,
    tier,
    matchedProduct: bestProductName.slice(0, 160),
    reasons: reasons.slice(0, 6).map((r) => r.slice(0, 200)),
  };
}
