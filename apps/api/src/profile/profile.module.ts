import { type DynamicModule, Module } from '@nestjs/common';
import {
  createDefaultProfileIdentityResolver,
  PROFILE_IDENTITY_RESOLVER,
  type ProfileIdentityResolver,
} from './profile-auth.js';
import { ProfileController } from './profile.controller.js';
import { ProfileService } from './profile.service.js';

export interface ProfileModuleOptions {
  readonly identityResolver?: ProfileIdentityResolver;
}

@Module({})
export class ProfileModule {
  public static forRoot(options?: ProfileModuleOptions): DynamicModule {
    return {
      module: ProfileModule,
      controllers: [ProfileController],
      providers: [
        ProfileService,
        {
          provide: PROFILE_IDENTITY_RESOLVER,
          useValue: options?.identityResolver ?? createDefaultProfileIdentityResolver(),
        },
      ],
      exports: [ProfileService, PROFILE_IDENTITY_RESOLVER],
    };
  }
}
