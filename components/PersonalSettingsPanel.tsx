import React, { useState } from 'react';
import { JASPER_TIMEZONE } from '../constants';
import {
  cleanUserAddress,
  cleanWeatherLocation,
  readUserAddress,
  readWeatherLocation,
  writeUserAddress,
  writeWeatherLocation,
} from '../utils/personalSettings';

// What Jasper needs to know about the person using it. Saved on this Mac only.
export const PersonalSettingsPanel: React.FC = () => {
  const [address, setAddress] = useState(readUserAddress);
  const [location, setLocation] = useState(readWeatherLocation);
  const [saved, setSaved] = useState('');

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    const nextAddress = cleanUserAddress(address);
    const nextLocation = cleanWeatherLocation(location);
    writeUserAddress(nextAddress);
    writeWeatherLocation(nextLocation);
    setAddress(nextAddress);
    setLocation(nextLocation);
    setSaved(nextAddress
      ? `Saved. Jasper will call you ${nextAddress} from your next conversation.`
      : 'Saved. Jasper will not use a name or title for you.');
  };

  return (
    <section id="about-you" className="jx jx-card overflow-hidden" aria-labelledby="about-you-title">
      <header className="px-5 pb-3 pt-5">
        <h2 id="about-you-title" className="jx-title">About you</h2>
        <p className="jx-caption mt-1">How Jasper greets you and where it looks up the weather. This stays on this Mac.</p>
      </header>
      <form className="grid gap-4 px-5 pb-5 md:grid-cols-2" onSubmit={save}>
        <label className="grid gap-1.5">
          <span className="text-[13px] font-semibold">What should Jasper call you?</span>
          <input
            className="jx-input"
            value={address}
            maxLength={40}
            placeholder="For example Sam, Dr. Rivera, or Chief"
            autoComplete="off"
            onChange={event => { setAddress(event.target.value); setSaved(''); }}
          />
          <span className="jx-caption">Leave this empty and Jasper will not use a name or title.</span>
        </label>
        <label className="grid gap-1.5">
          <span className="text-[13px] font-semibold">Your city, for the weather</span>
          <input
            className="jx-input"
            value={location}
            maxLength={80}
            placeholder="For example Austin, Texas"
            autoComplete="off"
            onChange={event => { setLocation(event.target.value); setSaved(''); }}
          />
          <span className="jx-caption">Used when you ask for the weather without naming a place.</span>
        </label>
        <div className="flex flex-wrap items-center gap-3 md:col-span-2">
          <button type="submit" className="jx-button">Save</button>
          <span className="jx-caption">Time zone: {JASPER_TIMEZONE} (from this Mac)</span>
          {saved && <span role="status" className="jx-chip jx-chip-green" style={{ whiteSpace: 'normal' }}>{saved}</span>}
        </div>
      </form>
    </section>
  );
};
