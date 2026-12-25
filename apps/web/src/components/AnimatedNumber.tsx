import type { JSX } from 'react'
import './AnimatedNumber.css'
import { cn } from '../ui'

const DIGITS = Array.from({ length: 10 }, (_, digit) => digit)

export function AnimatedNumber({ value, className }: { value: string; className?: string }): JSX.Element {
  const characters = Array.from(value)
  return (
    <span className={cn('rolling-number', className)}>
      <span className="sr-only">{value}</span>
      <span aria-hidden="true" className="rolling-number-value">
        {characters.map((character, index) => {
          const place = characters.length - index
          return /\d/.test(character)
            ? <span key={`digit-${place}`} className="rolling-number-digit">
              <span className="rolling-number-strip" style={{ transform: `translateY(${Number(character) * -10}%)` }}>
                {DIGITS.map((digit) => <span key={digit} data-character={digit} />)}
              </span>
            </span>
            : <span key={`mark-${place}`} data-character={character} />
        })}
      </span>
    </span>
  )
}
