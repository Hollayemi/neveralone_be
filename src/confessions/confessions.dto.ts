import { ArrayNotEmpty, ArrayUnique, IsIn, IsString, Length } from 'class-validator';
import { CATEGORIES } from '../common/categories.js';

export class CreateConfessionDto {
  @ArrayNotEmpty() @ArrayUnique() @IsIn(CATEGORIES, { each: true }) categories: string[];
  @IsString() @Length(10, 5000) body: string;
}
