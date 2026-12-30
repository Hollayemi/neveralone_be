import {
  ArrayMaxSize, ArrayNotEmpty, ArrayUnique, Equals, IsBoolean, IsEmail, IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, Min, ValidateIf,
} from 'class-validator';
import { CATEGORIES } from '../common/categories.js';

export class ApplyDto {
  @IsString() @Length(2, 40) displayName: string;
  @IsString() @Length(20, 1000) bio: string;
  @ArrayNotEmpty() @ArrayUnique() @IsIn(CATEGORIES, { each: true }) expertise: string[];
  @ArrayNotEmpty() @ArrayUnique() @IsString({ each: true }) languages: string[];
}

export class ApplicationDto extends ApplyDto {
  @Equals(true, { message: 'Please accept the code of conduct' }) acceptConduct: boolean;
}

export class AvailabilityDto {
  @IsBoolean() available: boolean;
}

export class ConsultantSettingsDto {
  @IsOptional() @IsBoolean() available?: boolean;
  @IsOptional() @IsBoolean() onCall?: boolean;
  @IsOptional() @IsBoolean() acceptConduct?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(72) replyHours?: number;
  @IsOptional() @IsBoolean() emailAlerts?: boolean;
  @IsOptional() @IsBoolean() smsAlerts?: boolean;
  // An empty string removes the saved contact.
  @ValidateIf((o) => o.notifyEmail !== undefined && o.notifyEmail !== '') @IsEmail() notifyEmail?: string;
  @ValidateIf((o) => o.notifyPhone !== undefined && o.notifyPhone !== '') @Matches(/^\+[1-9]\d{7,14}$/, { message: 'Write the phone number with its country code, like +2348012345678' }) notifyPhone?: string;
  @IsOptional() @ArrayMaxSize(168) @ArrayUnique() @IsInt({ each: true }) @Min(0, { each: true }) @Max(167, { each: true }) shifts?: number[];
}
