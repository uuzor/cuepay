import { WizardProvider } from "@/components/wizard/wizard-context";

export default function WizardLayout({ children }: { children: React.ReactNode }) {
  return <WizardProvider>{children}</WizardProvider>;
}
