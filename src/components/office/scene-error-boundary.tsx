"use client"

import { Component } from "react"

/**
 * Catches failures while drawing the office canvas (e.g. a 2D context that
 * can't be created) and shows the floor plan instead of a broken page.
 */
export class SceneErrorBoundary extends Component<
  { fallback: React.ReactNode; children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    console.warn(
      "The office canvas failed to draw; showing the floor plan instead.",
      error,
    )
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}
