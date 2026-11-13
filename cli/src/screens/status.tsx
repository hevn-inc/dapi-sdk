import { Box, Text } from 'ink';

import { Load } from '../controls.tsx';
import type { KybView } from '../desk.ts';
import { Format } from '../money.ts';
import { useKeymap, useShell } from '../shell.ts';
import { Card, Field, useLook } from '../ui.tsx';
import { StatusPill } from './shared.tsx';

export function StatusScreen() {
  const { desk, go, now } = useShell();
  const look = useLook();
  const { own } = desk.hevn;
  useKeymap([{ key: 'escape', label: 'home', run: () => go('home') }]);
  return (
    <Load load={async () => ({ profile: await own.profile(), kyb: await own.kyb.read<KybView>().catch(() => null) })} lines={6}>
      {({ profile, kyb }) => {
        const policy = Object.entries(profile.transferPolicy ?? {}).filter(([, value]) => typeof value === 'boolean');
        return (
          <Box flexDirection="column">
            <Card title="Account" aside={<StatusPill status={profile.status} />}>
              <Field label="Name">{profile.name ?? ''}</Field>
              <Field label="Email">{profile.email ?? desk.email}</Field>
              <Field label="Account id">{profile.id}</Field>
              <Field label="Address">{profile.baseSmartWallet ?? 'not available yet'}</Field>
              <Field label="Environment">{`${desk.production ? 'production' : 'sandbox'} · ${desk.host}`}</Field>
            </Card>
            <Card title="Verification" aside={<StatusPill status={kyb?.status ?? profile.kybStatus} />}>
              {profile.verifiedAt ? <Field label="Verified">{Format.ago(profile.verifiedAt, now())}</Field> : null}
              {kyb?.application ? (
                <Field label="Application">{`${Format.words(kyb.application.status)} · submitted ${Format.ago(kyb.application.submittedAt, now())}`}</Field>
              ) : null}
              {kyb?.application?.comment ? <Field label="Reviewer note">{kyb.application.comment}</Field> : null}
              {kyb?.missing?.length ? (
                <Field label="Still missing" tone="warn">
                  {kyb.missing.slice(0, 6).join(', ')}
                  {kyb.missing.length > 6 ? ` and ${kyb.missing.length - 6} more` : ''}
                </Field>
              ) : null}
              <Text dimColor>Read only. Verification is managed outside this app.</Text>
            </Card>
            {policy.length ? (
              <Card title="Transfer policy">
                {policy.map(([name, value]) => (
                  <Box key={name} gap={1}>
                    <Text color={look.tone(value ? 'ok' : undefined)} dimColor={!value}>
                      {value ? look.glyph.check : look.glyph.ring}
                    </Text>
                    <Text dimColor={!value}>{Format.words(name)}</Text>
                  </Box>
                ))}
              </Card>
            ) : null}
          </Box>
        );
      }}
    </Load>
  );
}
