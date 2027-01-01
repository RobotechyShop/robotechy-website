import * as React from 'react';
import { DayPicker } from 'react-day-picker';

import { cn } from '@/lib/utils';
import { buttonVariants } from '@/components/ui/button-variants';

export type CalendarProps = React.ComponentProps<typeof DayPicker>;

const monthButton = cn(
  buttonVariants({ variant: 'outline' }),
  'h-7 w-7 bg-transparent p-0 opacity-50 hover:opacity-100'
);

function Calendar({ className, classNames, showOutsideDays = true, ...props }: CalendarProps) {
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      className={cn('p-3', className)}
      classNames={{
        months: 'relative flex flex-col gap-4 sm:flex-row',
        month: 'space-y-4',
        month_caption: 'flex justify-center items-center h-7',
        caption_label: 'text-sm font-medium',
        nav: 'absolute inset-x-1 top-0 flex justify-between pointer-events-none',
        button_previous: cn(monthButton, 'pointer-events-auto'),
        button_next: cn(monthButton, 'pointer-events-auto'),
        chevron: 'fill-current',
        month_grid: 'w-full border-collapse',
        weekdays: 'flex',
        weekday: 'text-muted-foreground rounded-md w-9 font-normal text-[0.8rem]',
        week: 'flex w-full mt-2',
        day: 'h-9 w-9 text-center text-sm p-0 relative focus-within:z-20',
        day_button: cn(buttonVariants({ variant: 'ghost' }), 'h-9 w-9 p-0 font-normal'),
        selected:
          'rounded-md bg-primary text-primary-foreground [&>button:hover]:bg-primary [&>button:hover]:text-primary-foreground',
        today:
          '[&:not([aria-selected])]:bg-accent [&:not([aria-selected])]:text-accent-foreground rounded-md',
        outside: 'text-muted-foreground opacity-50 aria-selected:opacity-30',
        disabled: 'text-muted-foreground opacity-50',
        range_start: 'rounded-r-none',
        range_end: 'rounded-l-none',
        range_middle: 'rounded-none bg-accent text-accent-foreground',
        hidden: 'invisible',
        ...classNames,
      }}
      {...props}
    />
  );
}
Calendar.displayName = 'Calendar';

export { Calendar };
