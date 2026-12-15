import React, { useState, useEffect, useMemo } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  Modal,
  FlatList,
  ActivityIndicator,
  Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors, Typography, Spacing, Radius } from '../constants/theme';
import {
  COUNTRIES,
  getDefaultCountry,
  formatE164PhoneNumber,
  isValidE164PhoneNumber,
  findCountryByE164,
} from '../constants/countries';
import { authAPI } from '../services/api';
import { useAuth } from '../store/AuthContext';

export default function PhoneAuthForm({ mode = 'login', initialPhone = '', onSuccess, onCancel }) {
  const {
    registerWithPhone,
    loginWithPhonePassword,
    sendPhoneOtp,
    loginWithPhone,
    isLoading,
    error,
    clearError,
  } = useAuth();
  const isRegister = mode === 'register';

  const [authMethod, setAuthMethod] = useState('password'); // 'password' | 'otp'
  const [smsOtpEnabled, setSmsOtpEnabled] = useState(false);

  const [selectedCountry, setSelectedCountry] = useState(() => {
    const matched = initialPhone ? findCountryByE164(initialPhone) : null;
    return matched || getDefaultCountry();
  });
  const [phoneInput, setPhoneInput] = useState(() => {
    if (!initialPhone) return '';
    const matched = findCountryByE164(initialPhone);
    return matched && initialPhone.startsWith(matched.dialCode)
      ? initialPhone.slice(matched.dialCode.length)
      : initialPhone;
  });
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [sentPhoneNumber, setSentPhoneNumber] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [username, setUsername] = useState('');
  const [phoneCodeSent, setPhoneCodeSent] = useState(false);
  const [resendSeconds, setResendSeconds] = useState(0);
  const [fieldErrors, setFieldErrors] = useState({});
  const [localError, setLocalError] = useState('');

  const [showCountryModal, setShowCountryModal] = useState(false);
  const [countrySearch, setCountrySearch] = useState('');

  useEffect(() => {
    let active = true;
    authAPI
      .getPhoneConfig()
      .then((res) => {
        if (active && res?.smsOtpEnabled) {
          setSmsOtpEnabled(true);
        }
      })
      .catch(() => {
        // Default to password mode if config check fails
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (resendSeconds <= 0) return undefined;
    const timer = setTimeout(() => setResendSeconds((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(timer);
  }, [resendSeconds]);

  const filteredCountries = useMemo(() => {
    const query = countrySearch.trim().toLowerCase();
    if (!query) return COUNTRIES;
    return COUNTRIES.filter(
      (c) =>
        c.name.toLowerCase().includes(query) ||
        c.code.toLowerCase().includes(query) ||
        c.dialCode.includes(query)
    );
  }, [countrySearch]);

  const activeError = localError || error;

  const handlePhoneChange = (value) => {
    setPhoneInput(value);
    setLocalError('');
    if (error) clearError();
    setFieldErrors((prev) => ({ ...prev, phoneNumber: undefined }));

    if (value.trim().startsWith('+')) {
      const matched = findCountryByE164(value.trim().replace(/[\s()-]/g, ''));
      if (matched) setSelectedCountry(matched);
    }

    if (phoneCodeSent) {
      setPhoneCodeSent(false);
      setSentPhoneNumber('');
      setVerificationCode('');
    }
  };

  const handlePasswordSubmit = async () => {
    setLocalError('');
    if (error) clearError();

    const nextErrors = {};
    const e164 = formatE164PhoneNumber(phoneInput, selectedCountry);
    if (!isValidE164PhoneNumber(e164)) {
      nextErrors.phoneNumber = 'Enter a valid mobile number for the selected country.';
    }

    if (isRegister) {
      if (username.trim() && (username.trim().length < 3 || username.trim().length > 30)) {
        nextErrors.username = 'Username must be between 3 and 30 characters.';
      }
      if (!password || password.length < 6) {
        nextErrors.password = 'Password must be at least 6 characters.';
      }
      if (password !== confirmPassword) {
        nextErrors.confirmPassword = 'Passwords do not match.';
      }
    } else if (!password) {
      nextErrors.password = 'Password is required.';
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    const result = isRegister
      ? await registerWithPhone(e164, password, username.trim())
      : await loginWithPhonePassword(e164, password);

    if (result.success) {
      onSuccess?.();
    } else if (result.message) {
      setLocalError(result.message);
    }
  };

  const handleSendOtp = async () => {
    setLocalError('');
    if (error) clearError();

    const nextErrors = {};
    if (isRegister && username.trim() && (username.trim().length < 3 || username.trim().length > 30)) {
      nextErrors.username = 'Username must be between 3 and 30 characters.';
    }

    const e164 = formatE164PhoneNumber(phoneInput, selectedCountry);
    if (!isValidE164PhoneNumber(e164)) {
      nextErrors.phoneNumber = 'Enter a valid mobile number for the selected country.';
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    const result = await sendPhoneOtp(e164);
    if (result.success) {
      setSentPhoneNumber(e164);
      setVerificationCode('');
      setPhoneCodeSent(true);
      setResendSeconds(30);
    } else if (result.message) {
      setLocalError(result.message);
    }
  };

  const handleVerifyOtp = async () => {
    setLocalError('');
    if (error) clearError();

    const nextErrors = {};
    const e164 = sentPhoneNumber || formatE164PhoneNumber(phoneInput, selectedCountry);
    if (!isValidE164PhoneNumber(e164)) {
      nextErrors.phoneNumber = 'Enter a valid mobile number for the selected country.';
    }

    const cleanCode = verificationCode.trim();
    if (!/^\d{4,10}$/.test(cleanCode)) {
      nextErrors.verificationCode = 'Enter the SMS verification code.';
    }

    if (isRegister && username.trim() && (username.trim().length < 3 || username.trim().length > 30)) {
      nextErrors.username = 'Username must be between 3 and 30 characters.';
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    const result = await loginWithPhone(e164, cleanCode, isRegister ? username.trim() : undefined);
    if (result.success) {
      onSuccess?.();
    } else if (result.message) {
      setLocalError(result.message);
    }
  };

  const handleEditNumber = () => {
    setPhoneCodeSent(false);
    setSentPhoneNumber('');
    setVerificationCode('');
    setLocalError('');
    if (error) clearError();
  };

  const toggleAuthMethod = () => {
    setLocalError('');
    setFieldErrors({});
    if (error) clearError();
    setPhoneCodeSent(false);
    setSentPhoneNumber('');
    setVerificationCode('');
    setAuthMethod((prev) => (prev === 'password' ? 'otp' : 'password'));
  };

  const isOtpMode = authMethod === 'otp' && smsOtpEnabled;

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Text style={styles.title}>{isRegister ? 'Sign up with Mobile' : 'Sign in with Phone'}</Text>
        <TouchableOpacity
          onPress={onCancel}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        >
          <Ionicons name="close-circle" size={22} color={Colors.textMuted} />
        </TouchableOpacity>
      </View>

      {activeError ? (
        <View style={styles.inlineErrorBox}>
          <Ionicons name="alert-circle" size={16} color={Colors.error} />
          <Text style={styles.inlineErrorText}>{activeError}</Text>
        </View>
      ) : null}

      {isRegister && (
        <View style={styles.fieldGroup}>
          <Text style={styles.label}>Username (optional)</Text>
          <View style={[styles.inputBox, fieldErrors.username && styles.inputBoxError]}>
            <Ionicons name="person-outline" size={20} color={Colors.textMuted} />
            <TextInput
              style={styles.textInput}
              value={username}
              onChangeText={(val) => {
                setUsername(val);
                setFieldErrors((prev) => ({ ...prev, username: undefined }));
              }}
              placeholder="Choose a display name"
              placeholderTextColor={Colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>
          {fieldErrors.username ? <Text style={styles.errorText}>{fieldErrors.username}</Text> : null}
        </View>
      )}

      <View style={styles.fieldGroup}>
        <Text style={styles.label}>Mobile number (any country)</Text>
        <View style={styles.phoneRow}>
          <TouchableOpacity
            style={styles.countryPickerBtn}
            onPress={() => {
              setCountrySearch('');
              setShowCountryModal(true);
            }}
            disabled={isOtpMode && phoneCodeSent}
            activeOpacity={0.8}
          >
            <Text style={styles.countryFlag}>{selectedCountry.flag}</Text>
            <Text style={styles.countryDialCode}>{selectedCountry.dialCode}</Text>
            <Ionicons name="chevron-down" size={14} color={Colors.textSecondary} />
          </TouchableOpacity>

          <View
            style={[
              styles.inputBox,
              styles.phoneInputFlex,
              fieldErrors.phoneNumber && styles.inputBoxError,
              isOtpMode && phoneCodeSent && styles.inputBoxDisabled,
            ]}
          >
            <TextInput
              style={styles.textInput}
              value={phoneInput}
              onChangeText={handlePhoneChange}
              placeholder="Phone number"
              placeholderTextColor={Colors.textMuted}
              keyboardType="phone-pad"
              textContentType="telephoneNumber"
              autoComplete="tel"
              editable={!(isOtpMode && phoneCodeSent)}
            />
          </View>
        </View>
        {fieldErrors.phoneNumber ? <Text style={styles.errorText}>{fieldErrors.phoneNumber}</Text> : null}
      </View>

      {!isOtpMode ? (
        <>
          <View style={styles.fieldGroup}>
            <Text style={styles.label}>Password</Text>
            <View style={[styles.inputBox, fieldErrors.password && styles.inputBoxError]}>
              <Ionicons name="lock-closed-outline" size={20} color={Colors.textMuted} />
              <TextInput
                style={styles.textInput}
                value={password}
                onChangeText={(val) => {
                  setPassword(val);
                  setLocalError('');
                  if (error) clearError();
                  setFieldErrors((prev) => ({ ...prev, password: undefined }));
                }}
                placeholder={isRegister ? 'Min. 6 characters' : 'Enter your password'}
                placeholderTextColor={Colors.textMuted}
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <TouchableOpacity
                onPress={() => setShowPassword((prev) => !prev)}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Ionicons name={showPassword ? 'eye-off' : 'eye'} size={20} color={Colors.textMuted} />
              </TouchableOpacity>
            </View>
            {fieldErrors.password ? <Text style={styles.errorText}>{fieldErrors.password}</Text> : null}
          </View>

          {isRegister && (
            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Confirm Password</Text>
              <View style={[styles.inputBox, fieldErrors.confirmPassword && styles.inputBoxError]}>
                <Ionicons name="lock-closed-outline" size={20} color={Colors.textMuted} />
                <TextInput
                  style={styles.textInput}
                  value={confirmPassword}
                  onChangeText={(val) => {
                    setConfirmPassword(val);
                    setLocalError('');
                    if (error) clearError();
                    setFieldErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                  }}
                  placeholder="Repeat password"
                  placeholderTextColor={Colors.textMuted}
                  secureTextEntry={!showConfirmPassword}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <TouchableOpacity
                  onPress={() => setShowConfirmPassword((prev) => !prev)}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                >
                  <Ionicons name={showConfirmPassword ? 'eye-off' : 'eye'} size={20} color={Colors.textMuted} />
                </TouchableOpacity>
              </View>
              {fieldErrors.confirmPassword ? (
                <Text style={styles.errorText}>{fieldErrors.confirmPassword}</Text>
              ) : null}
            </View>
          )}

          <TouchableOpacity
            style={styles.submitBtn}
            onPress={handlePasswordSubmit}
            disabled={isLoading}
            activeOpacity={0.88}
          >
            {isLoading ? (
              <ActivityIndicator size="small" color={Colors.textInverse} />
            ) : (
              <Text style={styles.submitBtnText}>
                {isRegister ? 'Create Mobile Account' : 'Log In'}
              </Text>
            )}
          </TouchableOpacity>
        </>
      ) : (
        <>
          {phoneCodeSent && (
            <>
              <View style={styles.sentBanner}>
                <Ionicons name="checkmark-circle" size={16} color={Colors.success} />
                <Text style={styles.sentBannerText}>Code sent to {sentPhoneNumber}</Text>
                <TouchableOpacity onPress={handleEditNumber}>
                  <Text style={styles.changeNumberText}>Change</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.fieldGroup}>
                <Text style={styles.label}>SMS verification code</Text>
                <View style={[styles.inputBox, fieldErrors.verificationCode && styles.inputBoxError]}>
                  <Ionicons name="keypad-outline" size={20} color={Colors.textMuted} />
                  <TextInput
                    style={styles.textInput}
                    value={verificationCode}
                    onChangeText={(value) => {
                      setVerificationCode(value.replace(/\D/g, ''));
                      setLocalError('');
                      setFieldErrors((prev) => ({ ...prev, verificationCode: undefined }));
                    }}
                    placeholder="Enter 6-digit OTP"
                    placeholderTextColor={Colors.textMuted}
                    keyboardType="number-pad"
                    textContentType="oneTimeCode"
                    autoComplete="sms-otp"
                    maxLength={10}
                  />
                </View>
                {fieldErrors.verificationCode ? (
                  <Text style={styles.errorText}>{fieldErrors.verificationCode}</Text>
                ) : null}
              </View>
            </>
          )}

          <TouchableOpacity
            style={styles.submitBtn}
            onPress={phoneCodeSent ? handleVerifyOtp : handleSendOtp}
            disabled={isLoading}
            activeOpacity={0.88}
          >
            {isLoading ? (
              <ActivityIndicator size="small" color={Colors.textInverse} />
            ) : (
              <Text style={styles.submitBtnText}>
                {phoneCodeSent
                  ? isRegister
                    ? 'Verify & Create Account'
                    : 'Verify Code & Log In'
                  : 'Send OTP'}
              </Text>
            )}
          </TouchableOpacity>

          {phoneCodeSent && (
            <TouchableOpacity
              style={styles.linkBtn}
              onPress={handleSendOtp}
              disabled={isLoading || resendSeconds > 0}
            >
              <Text style={[styles.linkBtnText, resendSeconds > 0 && { opacity: 0.5 }]}>
                {resendSeconds > 0
                  ? `Resend OTP in ${resendSeconds}s`
                  : 'Resend verification code'}
              </Text>
            </TouchableOpacity>
          )}
        </>
      )}

      {smsOtpEnabled && (
        <TouchableOpacity style={styles.linkBtn} onPress={toggleAuthMethod}>
          <Text style={styles.methodSwitchText}>
            {isOtpMode ? 'Use password instead' : 'Sign in with SMS OTP instead'}
          </Text>
        </TouchableOpacity>
      )}

      <TouchableOpacity style={styles.linkBtn} onPress={onCancel}>
        <Text style={styles.linkBtnText}>← Choose another option</Text>
      </TouchableOpacity>

      {/* Searchable Country Picker Modal */}
      <Modal
        visible={showCountryModal}
        transparent
        animationType="slide"
        onRequestClose={() => setShowCountryModal(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Country</Text>
              <TouchableOpacity
                onPress={() => setShowCountryModal(false)}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Ionicons name="close" size={24} color={Colors.white} />
              </TouchableOpacity>
            </View>

            <View style={styles.searchBox}>
              <Ionicons name="search" size={18} color={Colors.textMuted} />
              <TextInput
                style={styles.searchInput}
                value={countrySearch}
                onChangeText={setCountrySearch}
                placeholder="Search country or code (e.g. India, +91, US)"
                placeholderTextColor={Colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
              />
              {countrySearch ? (
                <TouchableOpacity onPress={() => setCountrySearch('')}>
                  <Ionicons name="close-circle" size={18} color={Colors.textMuted} />
                </TouchableOpacity>
              ) : null}
            </View>

            <FlatList
              data={filteredCountries}
              keyExtractor={(item) => item.code}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => {
                const isSelected = item.code === selectedCountry.code;
                return (
                  <TouchableOpacity
                    style={[styles.countryItem, isSelected && styles.countryItemSelected]}
                    onPress={() => {
                      setSelectedCountry(item);
                      setShowCountryModal(false);
                    }}
                  >
                    <Text style={styles.countryItemFlag}>{item.flag}</Text>
                    <Text style={styles.countryItemName} numberOfLines={1}>
                      {item.name}
                    </Text>
                    <Text style={styles.countryItemDial}>{item.dialCode}</Text>
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={
                <Text style={styles.emptySearchText}>No matching country found.</Text>
              }
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#12121E',
    borderRadius: Radius.xl,
    padding: Spacing.xl,
    borderWidth: 1,
    borderColor: '#26263A',
    gap: 14,
    marginTop: 4,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  title: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.lg,
    color: Colors.white,
  },
  inlineErrorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(239, 68, 68, 0.14)',
    padding: Spacing.md,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.error,
  },
  inlineErrorText: {
    flex: 1,
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.xs,
    color: Colors.error,
  },
  fieldGroup: {
    gap: 6,
  },
  label: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.sm,
    color: '#D1D5DB',
  },
  phoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  countryPickerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: Colors.bgInput,
    borderRadius: Radius.md,
    paddingHorizontal: 12,
    paddingVertical: 14,
    borderWidth: 1.5,
    borderColor: Colors.border,
  },
  countryFlag: {
    fontSize: 18,
  },
  countryDialCode: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.base,
    color: Colors.white,
  },
  phoneInputFlex: {
    flex: 1,
  },
  inputBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.bgInput,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.base,
    paddingVertical: 14,
    gap: Spacing.sm,
    borderWidth: 1.5,
    borderColor: Colors.border,
  },
  inputBoxError: {
    borderColor: Colors.error,
  },
  inputBoxDisabled: {
    opacity: 0.65,
  },
  textInput: {
    flex: 1,
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.base,
    color: Colors.white,
    padding: 0,
  },
  errorText: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.xs,
    color: Colors.error,
  },
  sentBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(34, 197, 94, 0.12)',
    borderRadius: Radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: 'rgba(34, 197, 94, 0.35)',
  },
  sentBannerText: {
    flex: 1,
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.xs,
    color: Colors.success,
  },
  changeNumberText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.xs,
    color: Colors.primaryLight,
    textDecorationLine: 'underline',
  },
  submitBtn: {
    backgroundColor: Colors.primary,
    paddingVertical: 14,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
  },
  submitBtnText: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: 15,
    color: Colors.textInverse,
  },
  linkBtn: {
    alignItems: 'center',
    paddingVertical: 4,
  },
  linkBtnText: {
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.xs,
    color: Colors.textMuted,
  },
  methodSwitchText: {
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.xs,
    color: Colors.primaryLight,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.78)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: '#12121E',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    height: '78%',
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg,
    paddingBottom: Platform.OS === 'ios' ? 32 : 16,
    borderWidth: 1,
    borderColor: '#26263A',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.md,
  },
  modalTitle: {
    fontFamily: Typography.fontFamily.bold,
    fontSize: Typography.fontSize.lg,
    color: Colors.white,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: Colors.bgInput,
    borderRadius: Radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: Colors.border,
    marginBottom: Spacing.md,
  },
  searchInput: {
    flex: 1,
    fontFamily: Typography.fontFamily.regular,
    fontSize: Typography.fontSize.base,
    color: Colors.white,
    padding: 0,
  },
  countryItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderRadius: Radius.md,
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.05)',
  },
  countryItemSelected: {
    backgroundColor: 'rgba(255, 242, 26, 0.1)',
  },
  countryItemFlag: {
    fontSize: 22,
  },
  countryItemName: {
    flex: 1,
    fontFamily: Typography.fontFamily.medium,
    fontSize: Typography.fontSize.base,
    color: Colors.white,
  },
  countryItemDial: {
    fontFamily: Typography.fontFamily.semibold,
    fontSize: Typography.fontSize.base,
    color: Colors.primaryLight,
  },
  emptySearchText: {
    textAlign: 'center',
    color: Colors.textMuted,
    fontFamily: Typography.fontFamily.regular,
    marginTop: Spacing.xl,
  },
});
