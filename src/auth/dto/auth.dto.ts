import { Transform } from 'class-transformer';
import { Equals, IsDateString, IsString, Length, Matches } from 'class-validator';

const lower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

// Letters first and no "@" or ".", so emails and phone numbers do not fit. "hope-" is kept for anonymous IDs.
const SIGN_IN_NAME = /^(?!hope-)(?!.*\d{7})[a-z][a-z0-9-]{3,23}$/;

class NewPasswordDto {
  @IsString()
  @Length(10, 128)
  password: string;
}

export class ConfirmDto {
  // Used to check the age, then discarded.
  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true })
  birthDate: string;

  @Equals(true, { message: 'Please read and accept the terms and privacy policy' })
  consent: boolean;
}

export class RegisterDto extends NewPasswordDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true })
  birthDate: string;

  @Equals(true, { message: 'Please read and accept the terms and privacy policy' })
  consent: boolean;

  @Transform(lower)
  @Matches(SIGN_IN_NAME, { message: 'Use 4 to 24 letters, numbers or hyphens, starting with a letter' })
  loginName: string;
}

export class LoginDto {
  @Transform(lower)
  @IsString()
  @Length(3, 40)
  loginName: string;

  @IsString()
  @Length(1, 128)
  password: string;
}

export class RecoverDto extends NewPasswordDto {
  @IsString()
  @Length(16, 64)
  recoveryCode: string;
}

export class ChangePasswordDto extends NewPasswordDto {
  @IsString()
  @Length(1, 128)
  currentPassword: string;
}
