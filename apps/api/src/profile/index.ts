export { ProfileModule, type ProfileModuleOptions } from './profile.module.js';
export { ProfileService } from './profile.service.js';
export {
  createDefaultProfileIdentityResolver,
  PROFILE_IDENTITY_RESOLVER,
  type ProfileHeaderReader,
  type ProfileIdentityResolver,
  type ProfileRequestActor,
} from './profile-auth.js';
export {
  ProfileStoreError,
  SqliteProfileStore,
  type DeleteResumePdfInput,
  type OriginalResumePdf,
  type OriginalResumeReadScope,
  type ProfileMutationResult,
  type ProfilePublicInterface,
  type ProfileReadScope,
  type UploadResumePdfInput,
} from './profile-store.js';
export {
  normalizeContentType,
  validateOriginalPdfUpload,
  type PdfValidationResult,
  type ValidatedPdfUpload,
} from './pdf-validation.js';
