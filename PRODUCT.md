# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People assembling sample-based sequences for ProTracker-compatible playback.

## Product Purpose

Arrange imported audio across 64 positions on a single playback channel, hear the result, and export a MOD using a single packed sample instrument.

## Capabilities and Constraints

Audio stays local to the browser. Each imported sample has a grid row; if multiple samples are selected at one position, the earliest imported sample plays. A selectable ProTracker note controls the resampling rate and file-size tradeoff without shifting source pitch. The interface must expose timing, playback, and export, and make MOD format limitations actionable.

## Product Principles

- Keep editing and current playback position legible.
- Make the exported audio match the preview.
- Reject unsupported arrangements rather than silently changing them.
