import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  Map as GoogleMap,
  AdvancedMarker,
  Pin,
  InfoWindow,
  useMapsLibrary,
  useMap,
} from '@vis.gl/react-google-maps';
import {
  Search,
  Phone,
  Globe,
  Star,
  MapPin,
  Plus,
  Sparkles,
  Check,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import { BusinessProfile, MapSearchCandidate, Prospect, SiteAudit } from '../types';
import { createProspectFromCandidate, updateProspectEnrichmentOrProfile } from '../lib/firestoreStore';
import { computeProspectScore } from '../lib/scoringEngine';
import { getIdToken } from '../lib/firebase';

interface MapsProspectingViewProps {
  userId: string;
  existingProspects: Prospect[];
  businessProfile?: BusinessProfile;
  onNavigateCrm: () => void;
}

const DEFAULT_CENTER = { lat: 48.8566, lng: 2.3522 }; // Paris

function extractCityFromAddress(address: string): string {
  const parts = address.split(',').map((s) => s.trim());
  if (parts.length >= 2) {
    const cityPart = parts[parts.length - 2];
    return cityPart.replace(/^\d{5}\s*/, '').trim() || cityPart;
  }
  return '';
}

export const MapsProspectingView: React.FC<MapsProspectingViewProps> = ({
  userId,
  existingProspects,
  businessProfile,
  onNavigateCrm,
}) => {
  const placesLib = useMapsLibrary('places');
  const map = useMap();

  const [activityQuery, setActivityQuery] = useState('Agence immobilière');
  const [cityQuery, setCityQuery] = useState('Lyon, France');
  const [minRating, setMinRating] = useState<number>(0);
  const [maxResults, setMaxResults] = useState<number>(15);

  const [candidates, setCandidates] = useState<MapSearchCandidate[]>([]);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [activeCandidate, setActiveCandidate] = useState<MapSearchCandidate | null>(null);
  const [activeMarker, setActiveMarker] = useState<google.maps.marker.AdvancedMarkerElement | null>(null);
  const markerRefs = useRef<Record<string, google.maps.marker.AdvancedMarkerElement | null>>({});

  const [isSearching, setIsSearching] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState('');
  const [searchError, setSearchError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [mapCenter, setMapCenter] = useState(DEFAULT_CENTER);
  const [mapZoom, setMapZoom] = useState(12);

  const existingPlaceMap: Record<string, boolean> = {};
  for (const p of existingProspects) {
    if (p.placeId) existingPlaceMap[p.placeId] = true;
  }

  // Fit map bounds whenever candidates update
  useEffect(() => {
    if (!map || candidates.length === 0) return;
    const valid = candidates.filter((c) => c.lat !== 0 && c.lng !== 0);
    if (valid.length === 0) return;
    if (valid.length === 1) {
      map.panTo({ lat: valid[0].lat, lng: valid[0].lng });
      map.setZoom(14);
      return;
    }
    const bounds = new google.maps.LatLngBounds();
    for (const c of valid) {
      bounds.extend({ lat: c.lat, lng: c.lng });
    }
    map.fitBounds(bounds, 60);
  }, [map, candidates]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!placesLib) {
      setSearchError('Le module Google Places est en cours de chargement.');
      return;
    }
    const textQuery = `${activityQuery.trim()} ${cityQuery.trim()}`.trim();
    if (!textQuery) return;

    setIsSearching(true);
    setSearchError(null);
    setStatusNotice(null);
    setActiveCandidate(null);

    try {
      const request: google.maps.places.SearchByTextRequest = {
        textQuery,
        fields: [
          'id',
          'displayName',
          'formattedAddress',
          'location',
          'nationalPhoneNumber',
          'internationalPhoneNumber',
          'websiteURI',
          'rating',
          'userRatingCount',
          'primaryTypeDisplayName',
          'googleMapsURI',
          'businessStatus',
        ],
        maxResultCount: Math.min(20, Math.max(1, maxResults)),
        language: 'fr',
        region: 'FR',
        internalUsageAttributionIds: ['gmp_mcp_codeassist_v1_aistudio'],
      };

      if (minRating > 0) {
        request.minRating = minRating;
      }

      const { places } = await placesLib.Place.searchByText(request);

      const mapped: MapSearchCandidate[] = (places || []).map((place) => {
        const loc = place.location;
        const lat = loc ? loc.lat() : 0;
        const lng = loc ? loc.lng() : 0;
        const address = place.formattedAddress || '';
        return {
          placeId: place.id || `pl_${Math.random().toString(36).slice(2, 9)}`,
          companyName: place.displayName || 'Entreprise sans nom',
          category: place.primaryTypeDisplayName || activityQuery.trim(),
          address,
          city: extractCityFromAddress(address) || cityQuery.trim(),
          lat,
          lng,
          phone: place.internationalPhoneNumber || place.nationalPhoneNumber || '',
          website: place.websiteURI || '',
          googleMapsUri: place.googleMapsURI || '',
          rating: typeof place.rating === 'number' ? place.rating : 0,
          reviewCount: typeof place.userRatingCount === 'number' ? place.userRatingCount : 0,
          businessStatus: place.businessStatus || 'OPERATIONAL',
        };
      });

      setCandidates(mapped);
      const nextSelection: Record<string, boolean> = {};
      for (const c of mapped) {
        if (!existingPlaceMap[c.placeId]) {
          nextSelection[c.placeId] = true;
        }
      }
      setSelectedIds(nextSelection);

      if (mapped.length > 0 && mapped[0].lat && mapped[0].lng) {
        setMapCenter({ lat: mapped[0].lat, lng: mapped[0].lng });
        setMapZoom(13);
      } else if (mapped.length === 0) {
        setStatusNotice('Aucun établissement trouvé pour cette recherche. Essayez un autre secteur ou une ville plus large.');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        msg.includes('OVER_QUERY_LIMIT') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('429')
      ) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      setSearchError(msg || 'Impossible de lancer la recherche Google Maps.');
    } finally {
      setIsSearching(false);
    }
  };

  const toggleSelect = useCallback((placeId: string) => {
    setSelectedIds((prev) => ({ ...prev, [placeId]: !prev[placeId] }));
  }, []);

  const selectedCandidates = candidates.filter((c) => selectedIds[c.placeId]);

  const selectAllToggle = () => {
    if (selectedCandidates.length === candidates.length) {
      setSelectedIds({});
    } else {
      const all: Record<string, boolean> = {};
      for (const c of candidates) all[c.placeId] = true;
      setSelectedIds(all);
    }
  };

  const handleImport = async (withEnrichment: boolean) => {
    if (selectedCandidates.length === 0) return;
    setIsImporting(true);
    setSearchError(null);
    setStatusNotice(null);

    try {
      const idToken = withEnrichment ? await getIdToken() : null;
      let importedCount = 0;
      let emailsFound = 0;

      for (let i = 0; i < selectedCandidates.length; i++) {
        const c = selectedCandidates[i];
        setImportProgress(
          withEnrichment
            ? `Import et analyse site web (${i + 1}/${selectedCandidates.length}) : ${c.companyName}`
            : `Import CRM (${i + 1}/${selectedCandidates.length}) : ${c.companyName}`
        );

        const prospectId = await createProspectFromCandidate(userId, c, businessProfile);
        importedCount++;

        if (withEnrichment && idToken) {
          try {
            const res = await fetch('/api/enrich', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify({ website: c.website, phone: c.phone }),
            });
            if (res.ok) {
              const enriched = (await res.json()) as {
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
              if (enriched.email) emailsFound++;
              const enrichedProspect: Prospect = {
                id: prospectId,
                ownerId: userId,
                placeId: c.placeId,
                companyName: c.companyName,
                category: c.category,
                address: c.address,
                city: c.city,
                lat: c.lat,
                lng: c.lng,
                phone: c.phone,
                website: c.website,
                googleMapsUri: c.googleMapsUri,
                rating: c.rating,
                reviewCount: c.reviewCount,
                email: enriched.email || '',
                extraEmails: enriched.extraEmails || [],
                whatsapp: enriched.whatsapp || '',
                linkedin: enriched.linkedin || '',
                instagram: enriched.instagram || '',
                facebook: enriched.facebook || '',
                twitter: enriched.twitter || '',
                siteSummary: enriched.siteSummary || '',
                enriched: true,
                siteAudit: enriched.siteAudit,
                status: enriched.email || enriched.whatsapp ? 'enrichi' : 'nouveau',
                sequenceId: '',
                currentStep: 0,
                nextActionAt: '',
                lastContactedAt: '',
                gmailThreadId: '',
                gmailMessageId: '',
                notes: '',
                source: 'google_maps',
              };
              const scoring = computeProspectScore(enrichedProspect, businessProfile);
              await updateProspectEnrichmentOrProfile(prospectId, {
                email: enriched.email || '',
                extraEmails: enriched.extraEmails || [],
                whatsapp: enriched.whatsapp || '',
                linkedin: enriched.linkedin || '',
                instagram: enriched.instagram || '',
                facebook: enriched.facebook || '',
                twitter: enriched.twitter || '',
                siteSummary: enriched.siteSummary || '',
                enriched: true,
                siteAudit: enriched.siteAudit,
                scoring,
                status: enriched.email || enriched.whatsapp ? 'enrichi' : 'nouveau',
              });
            }
          } catch {
            // Enrichment failure on one website does not block import
          }
        }
      }

      setStatusNotice(
        withEnrichment
          ? `${importedCount} prospect(s) importé(s) et enrichi(s) (${emailsFound} e-mail(s) extrait(s)).`
          : `${importedCount} prospect(s) ajouté(s) au CRM.`
      );
      setSelectedIds({});
    } catch (err: unknown) {
      setSearchError(err instanceof Error ? err.message : 'Erreur lors de l’import.');
    } finally {
      setIsImporting(false);
      setImportProgress('');
    }
  };

  return (
    <div className="space-y-5">
      {/* Search Bar */}
      <form
        onSubmit={handleSearch}
        className="rounded-xl border border-slate-200 bg-white p-4"
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              Activité ou secteur ciblé
            </label>
            <input
              type="text"
              value={activityQuery}
              onChange={(e) => setActivityQuery(e.target.value)}
              placeholder="Ex. Agence immobilière, Restaurant, Plombier"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
              required
            />
          </div>
          <div className="md:col-span-3">
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              Ville ou zone géographique
            </label>
            <input
              type="text"
              value={cityQuery}
              onChange={(e) => setCityQuery(e.target.value)}
              placeholder="Ex. Lyon, Paris 11e, Bordeaux"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
              required
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              Note minimale
            </label>
            <select
              value={minRating}
              onChange={(e) => setMinRating(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            >
              <option value={0}>Toutes notes</option>
              <option value={3.5}>3.5+ étoiles</option>
              <option value={4}>4.0+ étoiles</option>
              <option value={4.5}>4.5+ étoiles</option>
            </select>
          </div>
          <div className="md:col-span-1">
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              Max
            </label>
            <select
              value={maxResults}
              onChange={(e) => setMaxResults(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 tabular-nums focus:border-blue-600 focus:outline-none"
            >
              <option value={10}>10</option>
              <option value={15}>15</option>
              <option value={20}>20</option>
            </select>
          </div>
          <div className="md:col-span-2 flex items-end">
            <button
              type="submit"
              disabled={isSearching || !placesLib}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {isSearching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
              Rechercher
            </button>
          </div>
        </div>
      </form>

      {searchError && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {searchError}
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

      {/* Split Layout: Results List + Interactive Google Map */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-stretch">
        {/* Results Panel */}
        <div className="lg:col-span-6 flex flex-col rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 bg-slate-50/70">
            <div className="flex items-center gap-3">
              <h2 className="text-sm font-semibold text-slate-900">
                Résultats Google Maps
              </h2>
              <span className="text-xs text-slate-500 tabular-nums">
                {candidates.length} établissement(s)
              </span>
            </div>
            {candidates.length > 0 && (
              <button
                type="button"
                onClick={selectAllToggle}
                className="text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap shrink-0"
              >
                {selectedCandidates.length === candidates.length ? 'Tout désélectionner' : 'Tout sélectionner'}
              </button>
            )}
          </div>

          {candidates.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
              <MapPin className="h-8 w-8 text-slate-300" />
              <p className="mt-3 text-sm font-medium text-slate-700">
                Lancez une recherche locale pour extraire vos prospects
              </p>
              <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-500">
                ProspecMap récupère les numéros de téléphone, adresses et sites web directement depuis Google Maps, puis explore les sites pour extraire e-mails, WhatsApp et réseaux sociaux.
              </p>
            </div>
          ) : (
            <div className="max-h-[460px] divide-y divide-slate-100 overflow-y-auto">
              {candidates.map((c) => {
                const isSelected = Boolean(selectedIds[c.placeId]);
                const alreadyInCrm = Boolean(existingPlaceMap[c.placeId]);
                const isActive = activeCandidate?.placeId === c.placeId;

                return (
                  <div
                    key={c.placeId}
                    className={`flex items-start gap-3 px-4 py-3 transition-colors cursor-pointer ${
                      isActive ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                    }`}
                    onClick={() => {
                      setActiveCandidate(c);
                      setActiveMarker(markerRefs.current[c.placeId] || null);
                      if (map && c.lat && c.lng) {
                        map.panTo({ lat: c.lat, lng: c.lng });
                      }
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelect(c.placeId)}
                      onClick={(e) => e.stopPropagation()}
                      className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      aria-label={`Sélectionner ${c.companyName}`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-sm font-semibold text-slate-900">
                          {c.companyName}
                        </p>
                        {alreadyInCrm && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 whitespace-nowrap shrink-0">
                            <Check className="h-3.5 w-3.5" />
                            Dans CRM
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                        <span>{c.category}</span>
                        {c.rating > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-0.5 text-slate-700 tabular-nums">
                              <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                              {c.rating.toFixed(1)} ({c.reviewCount})
                            </span>
                          </>
                        )}
                      </div>
                      <p className="mt-1 truncate text-xs text-slate-500">{c.address}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-slate-600">
                        {c.phone && (
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                            <Phone className="h-3 w-3 text-slate-400" />
                            {c.phone}
                          </span>
                        )}
                        {c.website ? (
                          <span className="inline-flex items-center gap-1 text-blue-600 truncate max-w-[220px]">
                            <Globe className="h-3 w-3 shrink-0" />
                            {c.website.replace(/^https?:\/\/(www\.)?/, '').split('/')[0]}
                          </span>
                        ) : (
                          <span className="text-slate-400">Sans site web</span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Action Footer */}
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
                    {selectedCandidates.length} sélectionné(s)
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
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Importer &amp; Enrichir (Emails / WhatsApp / Réseaux)
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Interactive Google Map */}
        <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="h-[520px] w-full">
            <GoogleMap
              defaultCenter={mapCenter}
              defaultZoom={mapZoom}
              mapId="DEMO_MAP_ID"
              gestureHandling="greedy"
              internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
              style={{ width: '100%', height: '100%' }}
            >
              {candidates
                .filter((c) => c.lat !== 0 && c.lng !== 0)
                .map((c) => {
                  const isActive = activeCandidate?.placeId === c.placeId;
                  const isImported = Boolean(existingPlaceMap[c.placeId]);
                  return (
                    <AdvancedMarker
                      key={c.placeId}
                      ref={(el) => {
                        markerRefs.current[c.placeId] = el;
                      }}
                      position={{ lat: c.lat, lng: c.lng }}
                      zIndex={isActive ? 100 : 1}
                      onClick={() => {
                        setActiveCandidate(c);
                        setActiveMarker(markerRefs.current[c.placeId] || null);
                      }}
                    >
                      <Pin
                        background={isActive ? '#2563EB' : isImported ? '#16A34A' : '#0F172A'}
                        borderColor="#FFFFFF"
                        glyphColor="#FFFFFF"
                      />
                    </AdvancedMarker>
                  );
                })}

              {activeCandidate && activeMarker && (
                <InfoWindow
                  anchor={activeMarker}
                  onCloseClick={() => {
                    setActiveCandidate(null);
                    setActiveMarker(null);
                  }}
                >
                  <div className="max-w-[240px] p-1 text-slate-900">
                    <p className="text-sm font-semibold">{activeCandidate.companyName}</p>
                    <p className="mt-0.5 text-xs text-slate-600">{activeCandidate.address}</p>
                    {activeCandidate.phone && (
                      <p className="mt-1 text-xs font-mono text-slate-700">
                        {activeCandidate.phone}
                      </p>
                    )}
                    <div className="mt-2 flex items-center gap-3">
                      {activeCandidate.googleMapsUri && (
                        <a
                          href={activeCandidate.googleMapsUri}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline"
                        >
                          Google Maps
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                      {activeCandidate.website && (
                        <a
                          href={activeCandidate.website}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:underline"
                        >
                          Site web
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </div>
                </InfoWindow>
              )}
            </GoogleMap>
          </div>
        </div>
      </div>
    </div>
  );
};
