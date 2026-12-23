export const PROFILE_PATHS = {
  profile: '/profile',
  start: '/start',
  startName: '/start/name',
  startResume: '/start/resume',
  startExperience: '/start/experience',
  startRoles: '/start/roles',
  startLocation: '/start/location',
  startMusts: '/start/musts',
} as const;

export type ProfilePath = (typeof PROFILE_PATHS)[keyof typeof PROFILE_PATHS];

export type ProfileWizardPath =
  | typeof PROFILE_PATHS.startName
  | typeof PROFILE_PATHS.startResume
  | typeof PROFILE_PATHS.startExperience
  | typeof PROFILE_PATHS.startRoles
  | typeof PROFILE_PATHS.startLocation
  | typeof PROFILE_PATHS.startMusts;

export interface ProfileModeSearch {
  readonly mode?: 'edit';
}

export function validateProfileModeSearch(search: Record<string, unknown>): ProfileModeSearch {
  return search.mode === 'edit' ? { mode: 'edit' } : {};
}
