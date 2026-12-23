import {
  controlledCatalogPostingSchema,
  matchingProfileSnapshotSchema,
  parseAuthenticatedParticipant,
  parseParticipantId,
  parsePostingId,
  type AuthenticatedParticipant,
  type ControlledCatalogPosting,
  type MatchingProfileSnapshot,
  type ParticipantId,
  type PostingId,
} from '@tapjob/shared';
import type {
  ControlledCatalogPort,
  OpeningsClockPort,
  ProfileReaderPort,
} from './ports.js';

export const DEFAULT_STATIC_FIXTURE_UPDATED_AT = '2026-12-22T00:00:00.000Z';

export const DEFAULT_FIXTURE_PARTICIPANT_ID: ParticipantId =
  parseParticipantId('part_fixture_renee');

export const DEFAULT_FIXTURE_PARTICIPANT: AuthenticatedParticipant = parseAuthenticatedParticipant({
  participantId: DEFAULT_FIXTURE_PARTICIPANT_ID,
  role: 'participant',
  authSource: 'web_session',
  subjectId: 'fixture:renee-calloway',
  displayName: 'Renee',
});

export function createDefaultFixtureProfile(
  participantId: ParticipantId = DEFAULT_FIXTURE_PARTICIPANT_ID,
): MatchingProfileSnapshot {
  return matchingProfileSnapshotSchema.parse({
    participantId,
    profileVersion: 'prof_v1',
    updatedAt: '2026-12-22T16:00:00.000Z',
    firstName: 'Renee',
    resumeFilename: 'Renee-Calloway-Resume.pdf',
    workExperience:
      'Three years stocking shelves and receiving deliveries at a grocery store. Ran a register on weekends. Used a pallet jack.',
    desiredRoles: [
      'stock associate',
      'cashier',
      'warehouse associate',
      'receiving clerk',
    ],
    location: 'Spokane, WA',
    workplaceTypes: ['in_person'],
    relocation: 'no',
    mustHaves: ['At least $19 an hour', 'No overnight shifts', 'No Sundays'],
  });
}

export function normalizeCatalogDestinationUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    const normalizedPath = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${normalizedPath}`;
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

export function createDefaultControlledCatalogPostings(
  referenceNowIso: string,
): ControlledCatalogPosting[] {
  const rawPostings: ControlledCatalogPosting[] = [
    {
      postingId: parsePostingId('larkspur-stock-associate'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Stock Associate',
      employer: 'Larkspur Market',
      location: 'Spokane, WA',
      paySummary: '$20.50 an hour',
      description:
        'Synthetic controlled opening. Restock grocery aisles, unload morning deliveries, and keep backroom pallets organized. Shifts end by 6 PM, Monday to Saturday.',
      roleTags: ['stock associate', 'stocking', 'grocery', 'receiving'],
      siteDisplay: 'careers.larkspurmarket.example',
      formPath: '/jobs/larkspur-stock-associate/apply',
      destinationUrl: 'https://careers.larkspurmarket.example/jobs/larkspur-stock-associate/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: 20.5,
        hourlyPayMax: 20.5,
        workplaceType: 'in_person',
        schedule: 'Full-time, days',
        overnightShifts: false,
        sundayShifts: false,
        relocationRequired: false,
      },
      updatedAt: referenceNowIso,
      lastVerifiedAt: referenceNowIso,
      syntheticOnly: true,
    },
    {
      postingId: parsePostingId('cascade-warehouse-associate'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Warehouse Associate',
      employer: 'Cascade Bottle Supply',
      location: 'Spokane Valley, WA',
      paySummary: '$21 an hour',
      description:
        'Synthetic controlled opening. Operate pallet jack, receive inbound bottle shipments, and prepare day-shift orders. Monday to Friday, 6 AM to 2:30 PM.',
      roleTags: ['warehouse associate', 'receiving', 'pallet jack', 'warehouse'],
      siteDisplay: 'cascadebottle.example/jobs',
      formPath: '/jobs/cascade-warehouse-associate/apply',
      destinationUrl: 'https://cascadebottle.example/jobs/cascade-warehouse-associate/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: 21,
        hourlyPayMax: 21,
        workplaceType: 'in_person',
        schedule: 'Mon to Fri, 6 AM to 2:30 PM',
        overnightShifts: false,
        sundayShifts: false,
        relocationRequired: false,
      },
      updatedAt: referenceNowIso,
      lastVerifiedAt: referenceNowIso,
      syntheticOnly: true,
    },
    {
      postingId: parsePostingId('northgate-receiving-clerk'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Receiving Clerk',
      employer: 'Northgate Hardware',
      location: 'Spokane, WA',
      paySummary: '$19 to $22 an hour',
      description:
        'Synthetic practice job opening for the Tapjob rehearsal. Unload morning deliveries, log inventory counts, and keep receiving shelves organized. Daytime schedule, no overnight shifts, closed Sundays.',
      roleTags: ['receiving clerk', 'receiving', 'inventory', 'stock associate'],
      siteDisplay: 'northgatehardware.example/careers',
      formPath: '/jobs/northgate-receiving-clerk/apply',
      destinationUrl: 'https://northgatehardware.example/careers/jobs/northgate-receiving-clerk/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: 19,
        hourlyPayMax: 22,
        workplaceType: 'in_person',
        schedule: 'Full-time',
        overnightShifts: false,
        sundayShifts: false,
        relocationRequired: false,
      },
      updatedAt: referenceNowIso,
      lastVerifiedAt: referenceNowIso,
      syntheticOnly: true,
    },
    {
      postingId: parsePostingId('pine-garden-center-cashier'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Garden Center Cashier',
      employer: 'Pine & Petal Garden Center',
      location: 'Spokane, WA',
      paySummary: '$19.25 an hour',
      description:
        'Synthetic controlled opening. Run checkout register and assist shoppers in the garden center. Store closes at 7 PM; schedule days are discussed during hiring.',
      roleTags: ['cashier', 'register', 'retail'],
      siteDisplay: 'pineandpetal.example/work-with-us',
      formPath: '/jobs/pine-garden-center-cashier/apply',
      destinationUrl: 'https://pineandpetal.example/work-with-us/pine-garden-center-cashier/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: 19.25,
        hourlyPayMax: 19.25,
        workplaceType: 'in_person',
        schedule: 'Part-time',
        overnightShifts: false,
        sundayShifts: null,
        relocationRequired: false,
      },
      updatedAt: referenceNowIso,
      lastVerifiedAt: referenceNowIso,
      syntheticOnly: true,
    },
    {
      postingId: parsePostingId('riverbend-front-end-cashier'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Front End Cashier',
      employer: 'Riverbend Community Co-op',
      location: 'Spokane, WA',
      paySummary: 'Pay not listed',
      description:
        'Synthetic controlled opening. Grocery cashier work close to home. Open 7 AM to 9 PM; you can choose your days off including Sundays.',
      roleTags: ['cashier', 'grocery', 'front end'],
      siteDisplay: 'riverbend.coop.example/jobs',
      formPath: '/jobs/riverbend-front-end-cashier/apply',
      destinationUrl: 'https://riverbend.coop.example/jobs/riverbend-front-end-cashier/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: null,
        hourlyPayMax: null,
        workplaceType: 'in_person',
        schedule: 'Full-time or part-time',
        overnightShifts: false,
        sundayShifts: false,
        relocationRequired: false,
      },
      updatedAt: referenceNowIso,
      lastVerifiedAt: referenceNowIso,
      syntheticOnly: true,
    },
    {
      postingId: parsePostingId('hollis-courtesy-clerk'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Courtesy Clerk',
      employer: 'Hollis Foods',
      location: 'Spokane, WA',
      paySummary: '$19 an hour',
      description:
        'Synthetic controlled opening. Grocery bagging, cart retrieval, and front-end support close to home. Day shifts only, you choose your days.',
      roleTags: ['clerk', 'cashier', 'grocery', 'stock associate'],
      siteDisplay: 'hollisfoods.example/jobs',
      formPath: '/jobs/hollis-courtesy-clerk/apply',
      destinationUrl: 'https://hollisfoods.example/jobs/hollis-courtesy-clerk/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: 19,
        hourlyPayMax: 19,
        workplaceType: 'in_person',
        schedule: 'Part-time, days',
        overnightShifts: false,
        sundayShifts: false,
        relocationRequired: false,
      },
      updatedAt: referenceNowIso,
      lastVerifiedAt: referenceNowIso,
      syntheticOnly: true,
    },
    {
      postingId: parsePostingId('larkspur-overnight-stocker'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Overnight Stock Associate',
      employer: 'Larkspur Market',
      location: 'Spokane, WA',
      paySummary: '$22 an hour',
      description:
        'Synthetic controlled opening. Restock store aisles overnight from 10 PM to 6:30 AM.',
      roleTags: ['stock associate', 'stocking', 'grocery'],
      siteDisplay: 'careers.larkspurmarket.example',
      formPath: '/jobs/larkspur-overnight-stocker/apply',
      destinationUrl: 'https://careers.larkspurmarket.example/jobs/larkspur-overnight-stocker/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: 22,
        hourlyPayMax: 22,
        workplaceType: 'in_person',
        schedule: 'Overnight, 10 PM to 6:30 AM',
        overnightShifts: true,
        sundayShifts: false,
        relocationRequired: false,
      },
      updatedAt: referenceNowIso,
      lastVerifiedAt: referenceNowIso,
      syntheticOnly: true,
    },
    {
      postingId: parsePostingId('northgate-sunday-cashier'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Weekend Cashier',
      employer: 'Northgate Hardware',
      location: 'Spokane, WA',
      paySummary: '$20 an hour',
      description:
        'Synthetic controlled opening. Hardware checkout register with required Saturday and Sunday shifts.',
      roleTags: ['cashier', 'retail'],
      siteDisplay: 'northgatehardware.example/careers',
      formPath: '/jobs/northgate-sunday-cashier/apply',
      destinationUrl: 'https://northgatehardware.example/careers/jobs/northgate-sunday-cashier/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: 20,
        hourlyPayMax: 20,
        workplaceType: 'in_person',
        schedule: 'Weekends including Sundays',
        overnightShifts: false,
        sundayShifts: true,
        relocationRequired: false,
      },
      updatedAt: referenceNowIso,
      lastVerifiedAt: referenceNowIso,
      syntheticOnly: true,
    },
    {
      postingId: parsePostingId('valley-part-time-stocker'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Part-Time Stocker',
      employer: 'Valley Depot',
      location: 'Spokane Valley, WA',
      paySummary: '$16.50 an hour',
      description:
        'Synthetic controlled opening. Daytime shelf stocking and price labeling.',
      roleTags: ['stock associate', 'stocking'],
      siteDisplay: 'valleydepot.example/jobs',
      formPath: '/jobs/valley-part-time-stocker/apply',
      destinationUrl: 'https://valleydepot.example/jobs/valley-part-time-stocker/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: 16.5,
        hourlyPayMax: 16.5,
        workplaceType: 'in_person',
        schedule: 'Part-time, days',
        overnightShifts: false,
        sundayShifts: false,
        relocationRequired: false,
      },
      updatedAt: referenceNowIso,
      lastVerifiedAt: referenceNowIso,
      syntheticOnly: true,
    },
    {
      postingId: parsePostingId('sound-relocation-warehouse-lead'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Warehouse Receiving Lead',
      employer: 'Sound Logistics',
      location: 'Seattle, WA',
      paySummary: '$24 an hour',
      description:
        'Synthetic controlled opening. On-site warehouse lead role in Seattle requiring relocation.',
      roleTags: ['warehouse associate', 'receiving clerk'],
      siteDisplay: 'soundlogistics.example/careers',
      formPath: '/jobs/sound-relocation-warehouse-lead/apply',
      destinationUrl:
        'https://soundlogistics.example/careers/jobs/sound-relocation-warehouse-lead/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: 24,
        hourlyPayMax: 24,
        workplaceType: 'in_person',
        schedule: 'Full-time, Mon to Fri',
        overnightShifts: false,
        sundayShifts: false,
        relocationRequired: true,
      },
      updatedAt: referenceNowIso,
      lastVerifiedAt: referenceNowIso,
      syntheticOnly: true,
    },
  ];

  return rawPostings.map((posting) => controlledCatalogPostingSchema.parse(posting));
}

export class InMemoryProfileReader implements ProfileReaderPort {
  private readonly profiles = new Map<ParticipantId, MatchingProfileSnapshot>();

  public constructor(initialProfiles: readonly MatchingProfileSnapshot[] = []) {
    for (const profile of initialProfiles) {
      this.setProfile(profile);
    }
  }

  public setProfile(profile: MatchingProfileSnapshot): void {
    const validated = matchingProfileSnapshotSchema.parse(profile);
    this.profiles.set(validated.participantId, validated);
  }

  public getLatestProfile(actor: AuthenticatedParticipant): MatchingProfileSnapshot | null {
    return this.profiles.get(actor.participantId) ?? null;
  }
}

export interface InMemoryControlledCatalogOptions {
  readonly clock?: OpeningsClockPort;
  readonly liveVerification?: boolean;
}

export class InMemoryControlledCatalog implements ControlledCatalogPort {
  private readonly postings = new Map<PostingId, ControlledCatalogPosting>();
  private readonly liveVerifiedIds = new Set<PostingId>();
  private readonly clock: OpeningsClockPort | undefined;

  public constructor(
    initialPostings: readonly ControlledCatalogPosting[] = [],
    options?: InMemoryControlledCatalogOptions,
  ) {
    this.clock = options?.clock;
    const liveVerifyInitial = options?.liveVerification === true && options.clock !== undefined;
    for (const posting of initialPostings) {
      this.upsertPosting(posting, { liveVerify: liveVerifyInitial });
    }
  }

  /**
   * Inserts or updates a synthetic controlled-catalog fixture.
   * By default (`liveVerify` omitted/false), the fixture's explicit `lastVerifiedAt`
   * is preserved untouched so intentionally stale fixture cases stay stale.
   */
  public upsertPosting(
    posting: ControlledCatalogPosting,
    options?: { readonly liveVerify?: boolean },
  ): void {
    const validated = controlledCatalogPostingSchema.parse(posting);
    this.postings.set(validated.postingId, validated);
    if (options?.liveVerify === true && this.clock !== undefined) {
      this.liveVerifiedIds.add(validated.postingId);
    } else {
      this.liveVerifiedIds.delete(validated.postingId);
    }
  }

  public removePosting(postingId: PostingId): void {
    this.postings.delete(postingId);
    this.liveVerifiedIds.delete(postingId);
  }

  private materializeCheckedPosting(posting: ControlledCatalogPosting): ControlledCatalogPosting {
    if (this.clock !== undefined && this.liveVerifiedIds.has(posting.postingId)) {
      return {
        ...posting,
        lastVerifiedAt: this.clock.now().toISOString(),
      };
    }
    return posting;
  }

  public listPostings(): readonly ControlledCatalogPosting[] {
    return [...this.postings.values()].map((posting) => this.materializeCheckedPosting(posting));
  }

  public getPostingById(postingId: PostingId): ControlledCatalogPosting | null {
    const posting = this.postings.get(postingId);
    return posting === undefined ? null : this.materializeCheckedPosting(posting);
  }

  public getPostingByDestinationUrl(destinationUrl: string): ControlledCatalogPosting | null {
    const normalized = this.normalizeDestinationUrl(destinationUrl);
    if (normalized.length === 0) {
      return null;
    }
    for (const posting of this.postings.values()) {
      if (this.normalizeDestinationUrl(posting.destinationUrl) === normalized) {
        return this.materializeCheckedPosting(posting);
      }
      if (this.normalizeDestinationUrl(posting.formPath) === normalized) {
        return this.materializeCheckedPosting(posting);
      }
    }
    return null;
  }

  public normalizeDestinationUrl(destinationUrl: string): string {
    return normalizeCatalogDestinationUrl(destinationUrl);
  }
}

export class SystemOpeningsClock implements OpeningsClockPort {
  public now(): Date {
    return new Date();
  }
}
