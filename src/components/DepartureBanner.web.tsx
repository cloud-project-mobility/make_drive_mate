import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { watchDue, dismissDue, driveFromReminder } from '../services/notifications.web';
import type { DriveReminder } from '../domain/driveReminder';
import { Button, shared } from './ui';
export default function DepartureBanner({ account }: { account?: string }) {
  const [due, setDue] = useState<{ reminder: DriveReminder; title: string } | null>(null);
  useEffect(() => watchDue(setDue), []);
  if (!due || due.reminder.account !== account) return null;
  return (
    <View style={{ padding: 12, backgroundColor: 'white', gap: 4 }}>
      <Text accessibilityLiveRegion="polite" style={shared.heading}>
        {due.title}
      </Text>
      <View style={shared.row}>
        <Button title="주행" icon="navigation" onPress={() => driveFromReminder(due.reminder)} />
        <Button title="닫기" variant="ghost" onPress={dismissDue} />
      </View>
    </View>
  );
}
