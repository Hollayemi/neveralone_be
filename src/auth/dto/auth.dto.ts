import { IsString, Length, Matches } from 'class-validator';

const PUBLIC_ID = /^Hope-\d{6}$/;

class NewPasswordDto {
  @IsString()
  @Length(10, 128)
  password: string;
}

export class RegisterDto extends NewPasswordDto {}

export class LoginDto {
  @Matches(PUBLIC_ID)
  publicId: string;

  @IsString()
  @Length(1, 128)
  password: string;
}

export class RecoverDto extends NewPasswordDto {
  @Matches(PUBLIC_ID)
  publicId: string;

  @IsString()
  @Length(16, 64)
  recoveryCode: string;
}

export class ChangePasswordDto extends NewPasswordDto {
  @IsString()
  @Length(1, 128)
  currentPassword: string;
}
