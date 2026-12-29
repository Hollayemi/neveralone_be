import { PartialType } from '@nestjs/mapped-types';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { ApplyDto } from '../consultants/consultants.dto.js';

export class CreateConsultantDto extends ApplyDto {
  @IsOptional() @IsInt() @Min(1) @Max(50) maxCases?: number;
}

export class UpdateConsultantDto extends PartialType(CreateConsultantDto) {
  @IsOptional() @IsIn(['APPROVED', 'SUSPENDED']) status?: 'APPROVED' | 'SUSPENDED';
}
