"use client";
import { createContext, useContext, useState, useId } from "react";
export const ActionFeedback = createContext("");
import { Eye, EyeOff, LoaderCircle, X } from "lucide-react";
import Image from "next/image";
export function BrandLogo({ ink = false }: { ink?: boolean }) {
  return (
    <span className={"brand-logo" + (ink ? " brand-logo-ink" : "")}>
      <Image
        src="/images/logo/logo.png"
        width={1024}
        height={1024}
        alt="ACCADIO"
        unoptimized
        loading="eager"
      />
    </span>
  );
}
export function Brand({ small = false }: { small?: boolean }) {
  return (
    <div className={"brand " + (small ? "brand-small" : "")}>
      <BrandLogo />
      <small>CAKE MANAGEMENT</small>
    </div>
  );
}
export function PasswordInput({
  label = "Password",
  name = "password",
  autoComplete = "current-password",
  minLength,
  ...props
}: {
  label?: string;
  name?: string;
  autoComplete?: string;
  minLength?: number;
  required?: boolean;
  value?: string;
  onChange?: React.ChangeEventHandler<HTMLInputElement>;
}) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <span className="password-wrap">
        <input
          id={id}
          name={name}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          minLength={minLength}
          maxLength={128}
          required
          {...props}
        />
        <button
          className="reveal"
          type="button"
          onClick={() => setVisible(!visible)}
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
        >
          {visible ? <EyeOff size={19} /> : <Eye size={19} />}
        </button>
      </span>
    </div>
  );
}
export function Submit({
  busy,
  children,
}: {
  busy: boolean;
  children: React.ReactNode;
}) {
  return (
    <button className="button primary" type="submit" disabled={busy}>
      {busy ? (
        <>
          <LoaderCircle className="spin" size={18} /> Please wait…
        </>
      ) : (
        children
      )}
    </button>
  );
}
export function Notice({
  message,
  success = false,
}: {
  message: string;
  success?: boolean;
}) {
  return message ? (
    <div
      className={"notice " + (success ? "notice-success" : "")}
      role={success ? "status" : "alert"}
    >
      {message}
    </div>
  ) : null;
}
export function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
}) {
  const feedback = useContext(ActionFeedback);
  return (
    <dialog
      ref={(element) => {
        if (element && !element.open) element.showModal();
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      aria-label={title}
    >
      <header className="modal-header">
        <h2>{title}</h2>
        <button
          className="icon-button"
          type="button"
          onClick={onClose}
          aria-label="Close dialog"
        >
          <X size={20} />
        </button>
      </header>
      <div className="modal-content">
        <Notice message={feedback} />
        {children}
      </div>
    </dialog>
  );
}
