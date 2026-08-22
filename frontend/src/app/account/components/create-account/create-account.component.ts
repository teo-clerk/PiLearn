import { ChangeDetectorRef, Component } from '@angular/core';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { AuthService } from '../../services/auth.service';

type StrengthBand = 'weak' | 'medium' | 'strong';

const STRENGTH_LABELS: Record<StrengthBand, string> = {
  weak: 'Weak — add length, or mix in numbers and capitals.',
  medium: 'Reasonable. Twelve characters or more would be stronger.',
  strong: 'Strong.',
};

@Component({
  selector: 'app-create-account',
  imports: [ReactiveFormsModule, RouterModule],
  templateUrl: './create-account.component.html',
  styleUrls: ['../auth-card.css'],
})
export class CreateAccountComponent {
  createAccountForm: FormGroup;
  isLoading = false;
  errorMessage = '';

  passwordStrength = {
    weak: false,
    medium: false,
    strong: false,
  };

  /** Empty until something has been typed — an empty box is not a weak password. */
  strengthLabel = '';

  constructor(
    private fb: FormBuilder,
    private authService: AuthService,
    private router: Router,
    private cdr: ChangeDetectorRef,
  ) {
    this.createAccountForm = this.fb.group(
      {
        name: ['', Validators.required],
        email: ['', [Validators.required, Validators.email]],
        password: ['', [Validators.required, Validators.minLength(8)]],
        confirmPassword: ['', Validators.required],
      },
      { validators: this.passwordMatchValidator },
    );
  }

  passwordMatchValidator(form: FormGroup) {
    const password = form.get('password');
    const confirmPassword = form.get('confirmPassword');
    if (password && confirmPassword && password.value !== confirmPassword.value) {
      confirmPassword.setErrors({ mismatch: true });
    } else if (confirmPassword) {
      confirmPassword.setErrors(null);
    }
    return null;
  }

  checkPasswordStrength(password: string) {
    if (!password) {
      this.passwordStrength = { weak: false, medium: false, strong: false };
      this.strengthLabel = '';
      return;
    }

    const hasNumber = /\d/.test(password);
    const hasUpper = /[A-Z]/.test(password);
    const hasLower = /[a-z]/.test(password);

    let band: StrengthBand;
    if (password.length >= 12 && hasNumber && hasUpper && hasLower) {
      band = 'strong';
    } else if (
      password.length >= 8 &&
      ((hasNumber && hasLower) || (hasNumber && hasUpper) || (hasUpper && hasLower))
    ) {
      band = 'medium';
    } else {
      band = 'weak';
    }

    this.passwordStrength = {
      weak: band === 'weak',
      medium: band === 'medium',
      strong: band === 'strong',
    };
    this.strengthLabel = STRENGTH_LABELS[band];
  }

  onSubmit() {
    if (this.createAccountForm.invalid || this.isLoading) return;

    this.isLoading = true;
    this.errorMessage = '';
    this.cdr.detectChanges();

    this.authService.register(this.createAccountForm.value).subscribe({
      next: () => {
        this.isLoading = false;
        this.router.navigate(['/account/login']);
      },
      // Previously this navigated to /error, which discarded everything the visitor had
      // typed and gave no clue what was wrong. A taken email address is an ordinary
      // answer, not a crash — it belongs on the form.
      error: (err: unknown) => {
        this.isLoading = false;
        this.errorMessage = this.describe(err);
        this.cdr.detectChanges();
        console.error(err);
      },
    });
  }

  clearError() {
    this.errorMessage = '';
    this.cdr.detectChanges();
  }

  private describe(err: unknown): string {
    const status = (err as { status?: number })?.status;
    const message = (err as { error?: { message?: string } })?.error?.message;

    if (message) return message;
    if (status === 409) return 'An account with that email already exists.';
    if (status === 400) return 'Some of those details were rejected. Please check them.';
    if (status === 0) return 'Could not reach the server. Check your connection and try again.';
    return 'Your account could not be created. Please try again.';
  }
}
