import { ArrayNotEmpty, ArrayUnique, IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { CATEGORIES } from '../common/categories.js';

export class CreateConfessionDto {
  @ArrayNotEmpty() @ArrayUnique() @IsIn(CATEGORIES, { each: true }) categories: string[];
  @IsString() @Length(10, 5000) body: string;
}

export class AssignDto {
  // Omit for automatic matching.
  @IsOptional() @IsUUID() consultantId?: string;
}
