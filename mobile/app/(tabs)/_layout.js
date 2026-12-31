import { Tabs } from 'expo-router';
import { useEffect, useState } from 'react';
import { View, StyleSheet, Animated } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors, Typography, BOTTOM_TAB_HEIGHT, MINI_PLAYER_HEIGHT } from '../../constants/theme';
import MiniPlayer from '../../components/MiniPlayer';
import { usePlayer } from '../../store/PlayerContext';

function TabIcon({ name, focused }) {
  const [scale] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (!focused) return;
    scale.setValue(0.7);
    Animated.spring(scale, { toValue: 1, tension: 140, friction: 6, useNativeDriver: true }).start();
  }, [focused, scale]);

  return focused ? (
    <Animated.View style={[styles.activeIconWrap, { transform: [{ scale }] }]}>
      <LinearGradient
        colors={[Colors.primary, Colors.accent]}
        style={styles.activeIconBg}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
      >
        <Ionicons name={name} size={18} color={Colors.textInverse} />
      </LinearGradient>
    </Animated.View>
  ) : (
    <Ionicons name={`${name}-outline`} size={20} color={Colors.textMuted} />
  );
}

export default function TabsLayout() {
  const { currentTrack } = usePlayer();
  const insets = useSafeAreaInsets();
  const tabBarHeight = BOTTOM_TAB_HEIGHT + insets.bottom;

  return (
    <View style={styles.container}>
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarStyle: [
            styles.tabBar,
            {
              height: tabBarHeight,
              paddingBottom: Math.max(insets.bottom, 4),
            },
          ],
          tabBarActiveTintColor: Colors.primaryLight,
          tabBarInactiveTintColor: Colors.textMuted,
          tabBarLabelStyle: {
            fontFamily: Typography.fontFamily.medium,
            fontSize: 10,
            marginBottom: 2,
          },
          tabBarBackground: () => (
            <View style={[StyleSheet.absoluteFill, styles.tabBarBg]}>
              <View style={styles.tabBarTopBorder} />
            </View>
          ),
        }}
        sceneContainerStyle={{
          paddingBottom: currentTrack ? MINI_PLAYER_HEIGHT + 8 : 0,
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: 'Home',
            tabBarIcon: ({ focused }) => <TabIcon name="home" focused={focused} />,
          }}
        />
        <Tabs.Screen
          name="search"
          options={{
            title: 'Search',
            tabBarIcon: ({ focused }) => <TabIcon name="search" focused={focused} />,
          }}
        />
        <Tabs.Screen
          name="assistant"
          options={{
            title: 'Assistant',
            tabBarIcon: ({ focused }) => <TabIcon name="sparkles" focused={focused} />,
          }}
        />
        <Tabs.Screen
          name="library"
          options={{
            title: 'Library',
            tabBarIcon: ({ focused }) => <TabIcon name="library" focused={focused} />,
          }}
        />
        <Tabs.Screen
          name="profile"
          options={{
            title: 'Settings',
            tabBarIcon: ({ focused }) => <TabIcon name="person" focused={focused} />,
          }}
        />
      </Tabs>
      <MiniPlayer bottomOffset={tabBarHeight + 4} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.bg,
  },
  tabBar: {
    height: BOTTOM_TAB_HEIGHT,
    borderTopWidth: 0,
    backgroundColor: 'transparent',
    elevation: 0,
    paddingTop: 4,
    paddingBottom: 4,
  },
  tabBarBg: {
    backgroundColor: Colors.bgCard + 'F8',
  },
  tabBarTopBorder: {
    height: 0.5,
    backgroundColor: Colors.border,
  },
  activeIconWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  activeIconBg: {
    width: 38,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
