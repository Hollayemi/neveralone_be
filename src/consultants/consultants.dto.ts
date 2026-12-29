import { ArrayNotEmpty, ArrayUnique, IsBoolean, IsIn, IsString, Length } from 'class-validator';
import { CATEGORIES } from '../common/categories.js';

export class ApplyDto {
  @IsString() @Length(2, 40) displayName: string;
  @IsString() @Length(20, 1000) bio: string;
  @ArrayNotEmpty() @ArrayUnique() @IsIn(CATEGORIES, { each: true }) expertise: string[];
  @ArrayNotEmpty() @ArrayUnique() @IsString({ each: true }) languages: string[];
}

export class AvailabilityDto {
  @IsBoolean() available: boolean;
}
